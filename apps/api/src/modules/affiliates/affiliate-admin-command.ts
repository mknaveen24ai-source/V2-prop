/**
 * One audited, idempotent Admin command (PV-ROLLING-MODEL-002 design 6).
 *
 * The configuration services run their own transaction and store an `admin_audit_events` id
 * (foreign key), and the platform recorder returns only a boolean. The command therefore:
 *   1. claims the `Idempotency-Key` (scope `<prefix>:<command>`, prefix `affiliate-admin` or `billing-admin`, key `<adminId>:<key>`) and
 *      records the audit event in ONE transaction, then reads that event's id (DEV-8, U4);
 *   2. runs the service with `{ adminId, auditEventId }`;
 *   3. on success stores the response snapshot (`COMPLETED`); on failure records a
 *      `<ACTION>_FAILED` audit event with the stable error code and marks the key
 *      `FAILED_RETRYABLE`, so the same key and body may be retried.
 * A replay of a `COMPLETED` key returns the stored snapshot without running the service; the same
 * key with another body is `IDEMPOTENCY_CONFLICT`; a concurrent duplicate is
 * `IDEMPOTENCY_REQUEST_IN_PROGRESS` (an `IN_PROGRESS` claim older than two minutes is taken over).
 * Nothing here sends money or calls out of the database.
 */
import { createHash } from "node:crypto";
import { HttpException } from "@nestjs/common";
import { withTransaction } from "@propfirm/database";
import { currentAdminAudit, recordAdminAuditEvent } from "../../platform/audit/index.js";
import type { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import type { AdminAuditedActor } from "./affiliate-discount-service.js";
import { errorCodeOf, toHttpError } from "./affiliate-http-errors.js";

const STALE_CLAIM_SECONDS = 120;

export interface AdminCommand<Result> {
  /** Short command name, e.g. `commission-settings`: the idempotency scope is `<prefix>:<command>`. */
  readonly command: string;
  readonly adminId: string;
  readonly idempotencyKey: string;
  /** Everything that identifies the request (body and route parameters); fingerprinted. */
  readonly fingerprint: unknown;
  readonly targetId: string | null;
  readonly before?: unknown;
  readonly after?: unknown;
  readonly execute: (actor: AdminAuditedActor) => Promise<Result>;
}

export interface AdminCommandResult<Result> {
  readonly result: Result;
  readonly replayed: boolean;
}

function conflict(code: string): HttpException {
  return new HttpException({ code, message: "Request could not be completed" }, 409);
}

function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, nested: unknown) => {
    if (nested !== null && typeof nested === "object" && !Array.isArray(nested)) {
      return Object.fromEntries(
        Object.entries(nested as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)),
      );
    }
    return nested;
  });
}

export function requestFingerprint(value: unknown): string {
  return createHash("sha256").update(canonical(value), "utf8").digest("hex");
}

type Claim<Result> =
  | { readonly kind: "replay"; readonly snapshot: Result }
  | { readonly kind: "run"; readonly auditEventId: string };

export class AffiliateAdminCommandRunner {
  constructor(
    private readonly clients: Pick<RuntimeClients, "database">,
    /** Idempotency scope prefix: `affiliate-admin` here, `billing-admin` for the receipt release. */
    private readonly scopePrefix: "affiliate-admin" | "billing-admin" = "affiliate-admin",
  ) {}

  async run<Result>(input: AdminCommand<Result>): Promise<AdminCommandResult<Result>> {
    const scope = `${this.scopePrefix}:${input.command}`;
    const key = `${input.adminId}:${input.idempotencyKey}`;
    const fingerprint = requestFingerprint(input.fingerprint);
    const pool = this.clients.database.pool;

    const claim = await withTransaction(
      pool,
      async (tx): Promise<Claim<Result>> => {
        const inserted = await tx.query(
          `INSERT INTO idempotency_records
             (scope, idempotency_key, actor_type, actor_id, request_fingerprint, status, created_at, updated_at, expires_at)
           VALUES ($1, $2, 'ADMIN', $3, $4, 'IN_PROGRESS', clock_timestamp(), clock_timestamp(),
                   clock_timestamp() + interval '90 days')
           ON CONFLICT (scope, idempotency_key) DO NOTHING`,
          [scope, key, input.adminId, fingerprint],
        );
        if (inserted.rowCount === 0) {
          const existing = (
            await tx.query<{
              request_fingerprint: string;
              status: string;
              response_snapshot: unknown;
              stale: boolean;
            }>(
              `SELECT request_fingerprint, status, response_snapshot,
                      (clock_timestamp() - updated_at) > make_interval(secs => $3) AS stale
                 FROM idempotency_records WHERE scope = $1 AND idempotency_key = $2 FOR UPDATE`,
              [scope, key, STALE_CLAIM_SECONDS],
            )
          ).rows[0];
          if (existing === undefined) throw conflict("IDEMPOTENCY_REQUEST_IN_PROGRESS");
          if (existing.request_fingerprint !== fingerprint) throw conflict("IDEMPOTENCY_CONFLICT");
          if (existing.status === "COMPLETED") {
            await this.recordEvent(tx, {
              targetId: input.targetId,
              after: { idempotentReplay: true },
            });
            return { kind: "replay", snapshot: existing.response_snapshot as Result };
          }
          if (existing.status === "IN_PROGRESS" && !existing.stale)
            throw conflict("IDEMPOTENCY_REQUEST_IN_PROGRESS");
          await tx.query(
            `UPDATE idempotency_records SET status = 'IN_PROGRESS', updated_at = clock_timestamp()
              WHERE scope = $1 AND idempotency_key = $2`,
            [scope, key],
          );
        }
        const auditEventId = await this.recordEvent(tx, {
          targetId: input.targetId,
          before: input.before,
          after: input.after,
        });
        return { kind: "run", auditEventId };
      },
      { maximumAttempts: 3 },
    );

    if (claim.kind === "replay") return { result: claim.snapshot, replayed: true };

    let result: Result;
    try {
      result = await input.execute({ adminId: input.adminId, auditEventId: claim.auditEventId });
    } catch (error: unknown) {
      await this.recordFailure(scope, key, input, error);
      throw toHttpError(error, this.scopePrefix === "billing-admin" ? "BILLING" : "AFFILIATE");
    }
    const snapshot = JSON.parse(JSON.stringify(result ?? null)) as Result;
    const context = currentAdminAudit();
    await withTransaction(
      pool,
      async (tx) => {
        await tx.query(
          `UPDATE idempotency_records
              SET status = 'COMPLETED', response_snapshot = $3::jsonb, updated_at = clock_timestamp()
            WHERE scope = $1 AND idempotency_key = $2`,
          [scope, key, JSON.stringify(snapshot)],
        );
        // RV5-2 (Phase 9): the write-ahead audit event says the command was attempted; this one, in
        // the SAME transaction as the COMPLETED transition, says it finished, so the trail proves the
        // outcome and a COMPLETED key never exists without it.
        if (context !== undefined)
          await recordAdminAuditEvent(tx, {
            action: `${context.action}_COMPLETED`.slice(0, 120),
            targetId: input.targetId,
            after: { auditEventId: claim.auditEventId, idempotentReplay: false },
          });
      },
      { maximumAttempts: 3 },
    );
    return { result: snapshot, replayed: false };
  }

  /** A read-only call (preview) that is still audited so the surface needs no exemption. */
  async recordRead(input: {
    readonly targetId: string | null;
    readonly after?: unknown;
  }): Promise<void> {
    await withTransaction(this.clients.database.pool, async (tx) => {
      await this.recordEvent(tx, { targetId: input.targetId, after: input.after });
    });
  }

  private async recordEvent(
    tx: Parameters<Parameters<typeof withTransaction>[1]>[0],
    event: { targetId: string | null; before?: unknown; after?: unknown },
  ): Promise<string> {
    const context = currentAdminAudit();
    if (context === undefined || context.actor === undefined)
      throw new Error("ADMIN_AUDIT_CONTEXT_MISSING");
    const recorded = await recordAdminAuditEvent(tx, {
      targetId: event.targetId,
      ...(event.before === undefined ? {} : { before: event.before }),
      ...(event.after === undefined ? {} : { after: event.after }),
    });
    if (!recorded) throw new Error("ADMIN_AUDIT_CONTEXT_MISSING");
    const row = (
      await tx.query<{ id: string }>(
        `SELECT id FROM admin_audit_events
          WHERE request_id = $1 AND action = $2 AND actor_id = $3
          ORDER BY occurred_at DESC, id DESC LIMIT 1`,
        [context.requestId.slice(0, 200), context.action, context.actor.id],
      )
    ).rows[0];
    if (row === undefined) throw new Error("ADMIN_AUDIT_NOT_RECORDED");
    return row.id;
  }

  private async recordFailure<Result>(
    scope: string,
    key: string,
    input: AdminCommand<Result>,
    error: unknown,
  ): Promise<void> {
    const context = currentAdminAudit();
    try {
      await withTransaction(this.clients.database.pool, async (tx) => {
        await tx.query(
          `UPDATE idempotency_records SET status = 'FAILED_RETRYABLE', updated_at = clock_timestamp()
            WHERE scope = $1 AND idempotency_key = $2 AND status = 'IN_PROGRESS'`,
          [scope, key],
        );
        if (context !== undefined)
          await recordAdminAuditEvent(tx, {
            action: `${context.action}_FAILED`.slice(0, 120),
            targetId: input.targetId,
            after: { errorCode: errorCodeOf(error) },
          });
      });
    } catch {
      // The original error is the one the caller must see; a stale IN_PROGRESS claim self-heals.
    }
  }
}
