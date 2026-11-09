import { Inject, Injectable } from "@nestjs/common";
import {
  boundaryDayListSchema,
  type BoundaryDayItem,
  type BoundaryDayList,
  type BoundaryDayReleaseRequest,
  type BoundaryDayReleaseResult,
} from "@propfirm/contracts/admin-operations";
import {
  lockLifecycleAuthority,
  readDatabaseRiskNow,
  withTransaction,
  type DatabaseTransaction,
  type QueryResultRow,
} from "@propfirm/database";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";

/**
 * Admin release of a BLOCKED boundary day (PV-ROLLING-MODEL-002 Phase 8, design 5.1). FLAT EVIDENCE
 * ONLY: the SQL routine `release_blocked_boundary_day` (0060) rebuilds the daily risk row from the
 * durable capture, so no reference, equity, floor or balance number can enter through this adapter,
 * and an exposed capture is refused (`BOUNDARY_RELEASE_EXPOSED_PROOF_UNAVAILABLE`) until a
 * separately reviewed shared valuation exists. This service never imports Engine source and never
 * computes money.
 *
 * One transaction: lifecycle authority (only when a lifecycle version is fenced, parent first),
 * then account, then day authority (the routine's own order); the audit event, the release row and
 * the day hand-over commit or roll back together, leaving the restriction active on any failure.
 */

export interface BoundaryReleaseActor {
  readonly adminId: string;
  /** Records the transactional audit event (action RISK_BOUNDARY_DAY_RELEASE) and returns its id. */
  readonly recordAudit: (
    tx: DatabaseTransaction,
    after: Record<string, unknown>,
  ) => Promise<string>;
  /** Records the replay marker event; the original event stays the release's evidence. */
  readonly recordReplay: (tx: DatabaseTransaction) => Promise<void>;
}

export class BoundaryReleaseError extends Error {
  override readonly name = "BoundaryReleaseError";
  constructor(
    readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
  }
}

interface ReleaseRow extends QueryResultRow {
  id: string;
  trading_account_id: string;
  broker_trading_day: string;
  evidence_capture_id: string;
  daily_risk_state_id: string;
  admin_id: string;
  reason: string;
  audit_event_id: string;
  created_at: Date;
  equity_evidence: string | null;
}

const RELEASE_SELECT = `SELECT r.id, r.trading_account_id, r.broker_trading_day::text AS broker_trading_day,
       r.evidence_capture_id, r.daily_risk_state_id, r.admin_id, r.reason, r.audit_event_id,
       r.created_at, s.equity_evidence
  FROM account_day_boundary_releases r
  LEFT JOIN daily_risk_states s ON s.id = r.daily_risk_state_id`;

const ROUTINE_CODE = /^(BOUNDARY_[A-Z_]+|ACCOUNT_[A-Z_]+)$/;

function mapRelease(row: ReleaseRow, replayed: boolean): BoundaryDayReleaseResult {
  return {
    releaseId: row.id,
    tradingAccountId: row.trading_account_id,
    brokerTradingDay: row.broker_trading_day,
    evidenceCaptureId: row.evidence_capture_id,
    dailyRiskStateId: row.daily_risk_state_id,
    auditEventId: row.audit_event_id,
    evidence: "VERIFIED_FLAT",
    createdAt: row.created_at.toISOString(),
    replayed,
  };
}

@Injectable()
export class BoundaryDayReleaseService {
  constructor(@Inject(RuntimeClients) private readonly clients: RuntimeClients) {}

  release(
    accountId: string,
    day: string,
    input: BoundaryDayReleaseRequest,
    actor: BoundaryReleaseActor,
  ): Promise<BoundaryDayReleaseResult> {
    return withTransaction(this.clients.database.pool, async (tx) => {
      const prior = (
        await tx.query<ReleaseRow>(`${RELEASE_SELECT} WHERE r.idempotency_key = $1`, [
          input.idempotencyKey,
        ])
      ).rows[0];
      if (prior !== undefined) {
        if (
          prior.trading_account_id !== accountId ||
          prior.broker_trading_day !== day ||
          prior.evidence_capture_id !== input.captureId ||
          prior.admin_id !== actor.adminId ||
          prior.reason !== input.reason
        )
          throw new BoundaryReleaseError("BOUNDARY_RELEASE_IDEMPOTENCY_CONFLICT");
        await actor.recordReplay(tx);
        return mapRelease(prior, true);
      }

      // Parent first: a fenced lifecycle version is checked before any account lock.
      if (input.expectedLifecycleVersion !== undefined) {
        const authority = await lockLifecycleAuthority(
          tx,
          { by: "account", tradingAccountId: accountId },
          { subscription: false },
        );
        if (
          authority === null ||
          authority.lifecycle.version.toString() !== input.expectedLifecycleVersion
        )
          throw new BoundaryReleaseError(
            "ACCOUNT_LIFECYCLE_VERSION_CONFLICT",
            "Lifecycle version changed; refresh and review again",
          );
      }
      const account = await tx.query<QueryResultRow & { id: string }>(
        "SELECT id FROM trading_accounts WHERE id = $1 FOR UPDATE",
        [accountId],
      );
      if (account.rows[0] === undefined)
        throw new BoundaryReleaseError("BOUNDARY_RELEASE_ACCOUNT_UNKNOWN");
      const authority = (
        await tx.query<QueryResultRow & { fence_id: string; status: string }>(
          "SELECT fence_id, status FROM account_day_authorities WHERE trading_account_id = $1 FOR UPDATE",
          [accountId],
        )
      ).rows[0];
      if (authority === undefined || authority.status !== "BLOCKED")
        throw new BoundaryReleaseError("BOUNDARY_DAY_NOT_BLOCKED");
      if (authority.fence_id !== input.expectedFenceId)
        throw new BoundaryReleaseError(
          "STATE_CONFLICT",
          "The day authority fence changed; refresh and review again",
        );
      const capture = (
        await tx.query<QueryResultRow & { positions: number }>(
          `SELECT jsonb_array_length(exposure->'positions')::int AS positions
             FROM risk_boundary_captures
            WHERE id = $1 AND trading_account_id = $2 AND trading_day = $3::date`,
          [input.captureId, accountId, day],
        )
      ).rows[0];
      if (capture === undefined)
        throw new BoundaryReleaseError("BOUNDARY_RELEASE_CAPTURE_MISMATCH");
      // Flat evidence only. The routine refuses too; this fails before an audit row exists.
      if (capture.positions !== 0)
        throw new BoundaryReleaseError("BOUNDARY_RELEASE_EXPOSED_PROOF_UNAVAILABLE");
      if (input.quoteIds !== undefined && input.quoteIds.length > 0)
        throw new BoundaryReleaseError("BOUNDARY_RELEASE_REFERENCE_NOT_ACCEPTED");

      const auditEventId = await actor.recordAudit(tx, {
        brokerTradingDay: day,
        captureId: input.captureId,
        evidence: "VERIFIED_FLAT",
        reason: input.reason,
      });
      let releaseId: string;
      try {
        const called = await tx.query<QueryResultRow & { id: string }>(
          `SELECT public.release_blocked_boundary_day($1::uuid, $2::date, $3::uuid, $4::uuid, $5,
                  $6::uuid, $7, NULL::uuid[], NULL::numeric) AS id`,
          [
            accountId,
            day,
            input.captureId,
            actor.adminId,
            input.reason,
            auditEventId,
            input.idempotencyKey,
          ],
        );
        releaseId = called.rows[0]!.id;
      } catch (error) {
        const message = error instanceof Error ? error.message : "";
        if (ROUTINE_CODE.test(message)) throw new BoundaryReleaseError(message);
        throw error;
      }
      const row = (await tx.query<ReleaseRow>(`${RELEASE_SELECT} WHERE r.id = $1`, [releaseId]))
        .rows[0];
      if (row === undefined) throw new Error("BOUNDARY_RELEASE_NOT_RECORDED");
      return mapRelease(row, false);
    });
  }

  /**
   * Read-only list of an account's boundary days from durable evidence: the currently BLOCKED day
   * of the day authority and every recorded release, each with the capture's flat/exposed
   * classification and why it is or is not releasable by this adapter. Never writes, never
   * computes money; `expectedFenceId` is the authority's current fence (BLOCKED day only).
   */
  list(accountId: string): Promise<BoundaryDayList> {
    return withTransaction(this.clients.database.pool, async (tx) => {
      await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY", []);
      const asOf = (await readDatabaseRiskNow(tx)).text;
      const account = (
        await tx.query<QueryResultRow & { mode: string | null }>(
          "SELECT rule_snapshot->>'dailyReferenceMode' AS mode FROM trading_accounts WHERE id = $1",
          [accountId],
        )
      ).rows[0];
      if (account === undefined)
        throw Object.assign(new Error("TRADING_ACCOUNT_NOT_FOUND"), {
          code: "TRADING_ACCOUNT_NOT_FOUND",
        });
      const authority = (
        await tx.query<
          QueryResultRow & {
            status: string;
            blocked_reason: string | null;
            fence_id: string;
            day: string | null;
            permanent: boolean;
          }
        >(
          `SELECT status, blocked_reason, fence_id, diagnostic->>'day' AS day,
                  COALESCE(diagnostic->>'permanent', 'false') = 'true' AS permanent
             FROM account_day_authorities WHERE trading_account_id = $1`,
          [accountId],
        )
      ).rows[0];
      const released = (
        await tx.query<
          QueryResultRow & {
            id: string;
            day: string;
            evidence_capture_id: string;
            admin_id: string;
            audit_event_id: string;
            created_at: Date;
            authority_blocked_reason: string;
          }
        >(
          `SELECT id, broker_trading_day::text AS day, evidence_capture_id, admin_id, audit_event_id,
                  created_at, authority_blocked_reason
             FROM account_day_boundary_releases WHERE trading_account_id = $1
            ORDER BY broker_trading_day DESC LIMIT 199`,
          [accountId],
        )
      ).rows;
      const blockedDay =
        authority !== undefined && authority.status === "BLOCKED" && authority.day !== null
          ? authority.day
          : null;
      const days = [
        ...new Set([...(blockedDay === null ? [] : [blockedDay]), ...released.map((r) => r.day)]),
      ];
      const captures = new Map(
        (
          await tx.query<
            QueryResultRow & {
              id: string;
              day: string;
              closed_balance: string;
              captured_at: Date;
              positions: number;
            }
          >(
            `SELECT DISTINCT ON (trading_day) id, trading_day::text AS day,
                    closed_balance::text AS closed_balance, captured_at,
                    jsonb_array_length(exposure->'positions')::int AS positions
               FROM risk_boundary_captures
              WHERE trading_account_id = $1 AND trading_day = ANY($2::text[]::date[])
              ORDER BY trading_day, captured_at DESC`,
            [accountId, days],
          )
        ).rows.map((row) => [row.day, row]),
      );
      const items: BoundaryDayItem[] = days.map((day) => {
        const release = released.find((row) => row.day === day);
        const capture = captures.get(day);
        const evidence =
          capture === undefined ? "UNAVAILABLE" : capture.positions === 0 ? "FLAT" : "EXPOSED";
        const blocked = release === undefined && day === blockedDay;
        let reason: BoundaryDayItem["releaseReason"] = "ALREADY_RELEASED";
        if (release === undefined)
          reason =
            authority?.permanent === true
              ? "PERMANENT_BLOCK"
              : account.mode !== "EOD_EQUITY"
                ? "MODE_UNSUPPORTED"
                : evidence === "FLAT"
                  ? "FLAT_EVIDENCE_VERIFIED"
                  : evidence === "EXPOSED"
                    ? "EXPOSED_PROOF_UNAVAILABLE"
                    : "CAPTURE_UNAVAILABLE";
        return {
          day,
          state: release === undefined ? "BLOCKED" : "RELEASED",
          captureId: release?.evidence_capture_id ?? capture?.id ?? null,
          expectedFenceId: blocked ? (authority?.fence_id ?? null) : null,
          evidence,
          blockedReason: release?.authority_blocked_reason ?? authority?.blocked_reason ?? null,
          capturedOpenPositions: capture?.positions ?? null,
          closedBalance: capture?.closed_balance ?? null,
          capturedAt: capture === undefined ? null : capture.captured_at.toISOString(),
          releasable: blocked && reason === "FLAT_EVIDENCE_VERIFIED",
          releaseReason: reason,
          release:
            release === undefined
              ? null
              : {
                  releaseId: release.id,
                  adminId: release.admin_id,
                  auditEventId: release.audit_event_id,
                  createdAt: release.created_at.toISOString(),
                },
        };
      });
      items.sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));
      return boundaryDayListSchema.parse({ accountId, asOf, days: items });
    });
  }
}
