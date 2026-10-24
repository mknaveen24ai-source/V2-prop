import { createHash, randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { withTransaction, type QueryResultRow } from "@propfirm/database";
import { recordAdminAuditEvent } from "../../platform/audit/index.js";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { DrizzleUniversalFundedService } from "../funded/infrastructure/index.js";
import { audit, type AdminActionContext } from "../admin-governance/admin-governance.service.js";
import type { RiskHoldListFilters, RiskHoldResolutionInput } from "./risk-holds.schemas.js";

export class RiskHoldError extends Error {
  override readonly name = "RiskHoldError";

  constructor(
    readonly code:
      | "RISK_HOLD_NOT_FOUND"
      | "RISK_HOLD_ALREADY_RESOLVED"
      | "RISK_HOLD_STALE_VERSION"
      | "RISK_HOLD_DISPOSITION_NOT_ALLOWED"
      | "RISK_HOLD_EXISTING_BREACH_APPLIES"
      | "RISK_HOLD_BREACH_MISMATCH"
      | "RISK_HOLD_CURSOR_INVALID"
      | "IDEMPOTENCY_KEY_CONFLICT",
    message: string,
  ) {
    super(message);
  }
}

interface HoldRow extends QueryResultRow {
  readonly id: string;
  readonly trading_account_id: string;
  readonly public_account_id: string;
  readonly purpose: string;
  readonly account_status: string;
  readonly account_version: string;
  readonly hold_kind: "EPOCH_SUPERSEDED_BREACH" | "RISK_INTERVAL_UNCERTAIN";
  readonly source_scope: string;
  readonly source_key: string;
  readonly continuity_epoch_id: string | null;
  readonly account_version_at_hold: string;
  readonly account_status_at_hold: string;
  readonly affected_from: string;
  readonly affected_until: Date | null;
  readonly evidence_sha256: string;
  readonly status: string;
  readonly resolution_kind: string | null;
  readonly resolution_category: string | null;
  readonly resolution_reason: string | null;
  readonly resolution_evidence_sha256: string | null;
  readonly risk_breach_id: string | null;
  readonly resolved_by_admin_id: string | null;
  readonly resolved_at: Date | null;
  readonly reconciliation_attempts: number;
  readonly last_reconciliation_code: string | null;
  readonly last_reconciliation_at: Date | null;
  readonly created_at: Date;
  readonly version: string;
}

const HOLD_SELECT = `
  SELECT h.id,h.trading_account_id,a.public_account_id,a.purpose,a.status AS account_status,
         a.version::text AS account_version,h.hold_kind,h.source_scope,h.source_key,
         h.continuity_epoch_id,h.account_version_at_hold::text,h.account_status_at_hold,
         h.affected_from::text AS affected_from,h.affected_until,h.evidence_sha256,h.status,
         h.resolution_kind,h.resolution_category,h.resolution_reason,h.resolution_evidence_sha256,
         h.risk_breach_id,h.resolved_by_admin_id,h.resolved_at,h.reconciliation_attempts,
         h.last_reconciliation_code,h.last_reconciliation_at,h.created_at,h.version::text
    FROM account_risk_holds h JOIN trading_accounts a ON a.id=h.trading_account_id`;

const HOLD_SELECT_WITH_EVIDENCE = HOLD_SELECT.replace(
  "SELECT h.id,",
  "SELECT h.evidence,h.resolution_evidence,h.id,",
);

/** NO_CLAIM categories a reviewer may document per hold kind. Captured complete breach
 * evidence can only be dismissed by proving the evidence itself defective. */
const NO_CLAIM_CATEGORIES: Readonly<Record<HoldRow["hold_kind"], readonly string[]>> = {
  EPOCH_SUPERSEDED_BREACH: ["EVIDENCE_INVALID"],
  RISK_INTERVAL_UNCERTAIN: [
    "EVIDENCE_INVALID",
    "NO_THRESHOLD_CROSSING_PROVEN",
    "NOT_EXPOSED_DURING_INTERVAL",
  ],
};

function summary(row: HoldRow) {
  return Object.freeze({
    id: row.id,
    tradingAccountId: row.trading_account_id,
    publicAccountId: row.public_account_id,
    purpose: row.purpose,
    accountStatus: row.account_status,
    accountVersion: row.account_version,
    holdKind: row.hold_kind,
    sourceScope: row.source_scope,
    sourceKey: row.source_key,
    continuityEpochId: row.continuity_epoch_id,
    accountVersionAtHold: row.account_version_at_hold,
    accountStatusAtHold: row.account_status_at_hold,
    affectedFrom:
      row.affected_from === "-infinity" ? null : new Date(row.affected_from).toISOString(),
    affectedFromUnbounded: row.affected_from === "-infinity",
    affectedUntil: row.affected_until?.toISOString() ?? null,
    evidenceSha256: row.evidence_sha256,
    status: row.status,
    resolutionKind: row.resolution_kind,
    resolutionCategory: row.resolution_category,
    resolutionReason: row.resolution_reason,
    resolutionEvidenceSha256: row.resolution_evidence_sha256,
    riskBreachId: row.risk_breach_id,
    resolvedByAdminId: row.resolved_by_admin_id,
    resolvedAt: row.resolved_at?.toISOString() ?? null,
    reconciliationAttempts: row.reconciliation_attempts,
    lastReconciliationCode: row.last_reconciliation_code,
    lastReconciliationAt: row.last_reconciliation_at?.toISOString() ?? null,
    createdAt: row.created_at.toISOString(),
    version: row.version,
  });
}

function encodeCursor(row: HoldRow): string {
  return Buffer.from(JSON.stringify([row.created_at.toISOString(), row.id])).toString("base64url");
}

function decodeCursor(cursor: string): readonly [Date, string] {
  try {
    const [at, id] = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as unknown[];
    const parsed = new Date(String(at));
    if (Number.isNaN(parsed.getTime()) || typeof id !== "string" || !/^[0-9a-f-]{36}$/.test(id))
      throw new Error("invalid");
    return [parsed, id];
  } catch {
    throw new RiskHoldError("RISK_HOLD_CURSOR_INVALID", "Cursor is invalid");
  }
}

/** Authorized review of shared account risk holds (C3). Reads are keyset-paged over indexed
 * columns; a resolution locks the account, then the hold, is idempotent per actor key, and
 * writes the immutable disposition, an account event, an outbox message and the audit record
 * in one transaction. Evidence is never altered and a resolved hold is final. */
@Injectable()
export class RiskHoldsService {
  constructor(@Inject(RuntimeClients) private readonly clients: RuntimeClients) {}

  async list(filters: RiskHoldListFilters) {
    const after = filters.cursor === undefined ? null : decodeCursor(filters.cursor);
    const selected = await this.clients.database.query<HoldRow>(
      `${HOLD_SELECT}
        WHERE h.status=$1 AND ($2::uuid IS NULL OR h.trading_account_id=$2)
          AND ($3::text IS NULL OR h.hold_kind=$3)
          AND ($4::timestamptz IS NULL OR (h.created_at,h.id) > ($4::timestamptz,$5::uuid))
        ORDER BY h.created_at,h.id LIMIT $6`,
      [
        filters.status,
        filters.accountId ?? null,
        filters.kind ?? null,
        after?.[0] ?? null,
        after?.[1] ?? null,
        filters.limit + 1,
      ],
    );
    const page = selected.rows.slice(0, filters.limit);
    return Object.freeze({
      items: Object.freeze(page.map(summary)),
      nextCursor:
        selected.rows.length > filters.limit ? encodeCursor(page[page.length - 1]!) : null,
    });
  }

  async detail(holdId: string) {
    const selected = await this.clients.database.query<
      HoldRow & { evidence: unknown; resolution_evidence: unknown }
    >(`${HOLD_SELECT_WITH_EVIDENCE} WHERE h.id=$1`, [holdId]);
    const row = selected.rows[0];
    if (row === undefined)
      throw new RiskHoldError("RISK_HOLD_NOT_FOUND", "Risk hold was not found");
    const [breaches, epoch] = await Promise.all([
      this.clients.database.query<
        {
          id: string;
          rule_type: string;
          status: string;
          detected_at: Date;
          lifecycle_version: string;
        } & QueryResultRow
      >(
        `SELECT id,rule_type,status,detected_at,lifecycle_version::text FROM risk_breaches
          WHERE trading_account_id=$1 ORDER BY detected_at DESC,id DESC LIMIT 20`,
        [row.trading_account_id],
      ),
      row.continuity_epoch_id === null
        ? Promise.resolve(undefined)
        : this.clients.database.query<QueryResultRow>(
            `SELECT id,engine_instance_id,status,predecessor_state,opened_at,
                    evidence_complete_through,uncertain_from,uncertain_until,reconciled_by_epoch_id,
                    held_account_count,bootstrap_held_account_count
               FROM engine_risk_continuity_epochs WHERE id=$1`,
            [row.continuity_epoch_id],
          ),
    ]);
    const uncorrected = breaches.rows.filter((breach) => breach.status !== "CORRECTED");
    return Object.freeze({
      ...summary(row),
      evidence: row.evidence,
      resolutionEvidence: row.resolution_evidence,
      continuityEpoch: epoch?.rows[0] ?? null,
      accountBreaches: breaches.rows.map((breach) => ({
        id: breach.id,
        ruleType: breach.rule_type,
        status: breach.status,
        detectedAt: breach.detected_at.toISOString(),
        lifecycleVersion: breach.lifecycle_version,
      })),
      // What a reviewer may do now; anything else is refused server-side.
      allowedDispositions:
        row.status !== "PENDING_RECONCILIATION"
          ? []
          : uncorrected.length > 0
            ? ["EXISTING_BREACH"]
            : NO_CLAIM_CATEGORIES[row.hold_kind].map((category) => `NO_CLAIM:${category}`),
    });
  }

  /** A documented NO_CLAIM may unblock a benefit that a gate deferred while the hold was
   * pending. Funded creation for an approved KYC case is retried here; it is idempotent and
   * re-runs every gate, so any other unresolved hold still refuses it. */
  async #resumeDeferredBenefits(accountId: string, now: Date) {
    const sources = await this.clients.database.query<
      { source_challenge_id: string } & QueryResultRow
    >(
      `SELECT DISTINCT k.source_challenge_id FROM kyc_cases k
         JOIN challenge_phases p ON p.challenge_id=k.source_challenge_id
         JOIN challenge_phase_attempts a ON a.challenge_phase_id=p.id
        WHERE a.trading_account_id=$1 AND k.status='APPROVED'
          AND NOT EXISTS (SELECT 1 FROM funded_accounts f WHERE f.source_challenge_id=k.source_challenge_id)`,
      [accountId],
    );
    const resumed: string[] = [];
    const deferred: { sourceChallengeId: string; code: string }[] = [];
    for (const row of sources.rows) {
      try {
        await new DrizzleUniversalFundedService(this.clients.database).ensureForApprovedChallenge(
          row.source_challenge_id,
          now,
        );
        resumed.push(row.source_challenge_id);
      } catch (error: unknown) {
        const code = (error as { code?: unknown }).code;
        deferred.push({
          sourceChallengeId: row.source_challenge_id,
          code: typeof code === "string" ? code : "FUNDED_ACTIVATION_FAILED",
        });
      }
    }
    return Object.freeze({
      fundedActivationsResumed: resumed,
      fundedActivationsDeferred: deferred,
    });
  }

  async resolve(
    holdId: string,
    input: RiskHoldResolutionInput,
    context: AdminActionContext,
    now = new Date(),
  ) {
    const outcome = await this.#resolveInTransaction(holdId, input, context, now);
    // A replay retries the resumption too: it is idempotent and re-runs every gate.
    if (outcome.response.status !== "RESOLVED_NO_CLAIM") return outcome.response;
    return Object.freeze({
      ...outcome.response,
      ...(await this.#resumeDeferredBenefits(outcome.response.tradingAccountId, now)),
    });
  }

  #resolveInTransaction(
    holdId: string,
    input: RiskHoldResolutionInput,
    context: AdminActionContext,
    now: Date,
  ): Promise<{
    readonly response: { readonly status: unknown; readonly tradingAccountId: string };
  }> {
    const key = `${context.actorId}:${holdId}:${input.idempotencyKey}`;
    const fingerprint = createHash("sha256")
      .update(JSON.stringify({ holdId, ...input, idempotencyKey: undefined }))
      .digest("hex");
    return withTransaction(this.clients.database.pool, async (transaction) => {
      const discovered = await transaction.query<{ trading_account_id: string } & QueryResultRow>(
        "SELECT trading_account_id FROM account_risk_holds WHERE id=$1",
        [holdId],
      );
      const accountId = discovered.rows[0]?.trading_account_id;
      if (accountId === undefined)
        throw new RiskHoldError("RISK_HOLD_NOT_FOUND", "Risk hold was not found");
      // Account first, then the hold: the order of every hold writer and favorable gate.
      await transaction.query("SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE", [
        accountId,
      ]);
      const previous = await transaction.query<
        { request_fingerprint: string; response_snapshot: unknown } & QueryResultRow
      >(
        `SELECT request_fingerprint,response_snapshot FROM idempotency_records
          WHERE scope='ADMIN_RISK_HOLD_RESOLUTION' AND idempotency_key=$1 FOR UPDATE`,
        [key],
      );
      if (previous.rows[0] !== undefined) {
        if (previous.rows[0].request_fingerprint !== fingerprint)
          throw new RiskHoldError(
            "IDEMPOTENCY_KEY_CONFLICT",
            "Command key conflicts with its previous use",
          );
        await recordAdminAuditEvent(transaction, {
          after: { idempotentReplay: true, reason: input.reason },
          actor: { id: context.actorId, role: context.actorRole },
        });
        return {
          response: previous.rows[0].response_snapshot as {
            readonly status: unknown;
            readonly tradingAccountId: string;
          },
        };
      }
      const locked = await transaction.query<HoldRow>(
        `${HOLD_SELECT} WHERE h.id=$1 FOR UPDATE OF h`,
        [holdId],
      );
      const hold = locked.rows[0];
      if (hold === undefined || hold.trading_account_id !== accountId)
        throw new RiskHoldError("RISK_HOLD_NOT_FOUND", "Risk hold was not found");
      if (hold.status !== "PENDING_RECONCILIATION")
        throw new RiskHoldError(
          "RISK_HOLD_ALREADY_RESOLVED",
          "The risk hold already has a final disposition",
        );
      if (hold.version !== input.expectedVersion)
        throw new RiskHoldError(
          "RISK_HOLD_STALE_VERSION",
          "The risk hold changed; review it again",
        );
      const breaches = await transaction.query<{ id: string } & QueryResultRow>(
        `SELECT id FROM risk_breaches WHERE trading_account_id=$1 AND status<>'CORRECTED'
          ORDER BY detected_at DESC,id DESC`,
        [accountId],
      );
      let update: readonly unknown[];
      if (input.decision === "NO_CLAIM") {
        if (!NO_CLAIM_CATEGORIES[hold.hold_kind].includes(input.category))
          throw new RiskHoldError(
            "RISK_HOLD_DISPOSITION_NOT_ALLOWED",
            "This hold's evidence can only be dismissed by proving it defective",
          );
        // When a terminal breach already applies to the account, the hold is not waived.
        if (breaches.rows.length > 0)
          throw new RiskHoldError(
            "RISK_HOLD_EXISTING_BREACH_APPLIES",
            "A terminal breach already applies to this account",
          );
        update = [
          "RESOLVED_NO_CLAIM",
          "ADMIN_NO_CLAIM",
          input.category,
          JSON.stringify({
            ...input.evidence,
            reviewedHoldEvidenceSha256: hold.evidence_sha256,
          }),
          null,
        ];
      } else {
        if (!breaches.rows.some((breach) => breach.id === input.riskBreachId))
          throw new RiskHoldError(
            "RISK_HOLD_BREACH_MISMATCH",
            "The breach does not apply to this account",
          );
        update = ["RESOLVED_CLAIMED", "ADMIN_EXISTING_BREACH", null, null, input.riskBreachId];
      }
      const updated = await transaction.query<{ version: string } & QueryResultRow>(
        `UPDATE account_risk_holds
            SET status=$2,resolution_kind=$3,resolution_category=$4,
                resolution_evidence=$5::jsonb,
                resolution_evidence_sha256=CASE WHEN $5::jsonb IS NULL THEN NULL
                  ELSE encode(sha256(convert_to($5::jsonb::text,'UTF8')),'hex') END,
                risk_breach_id=$6,resolution_reason=$7,resolved_by_admin_id=$8,
                resolution_idempotency_key=$9,resolved_at=$10,version=version+1
          WHERE id=$1 AND status='PENDING_RECONCILIATION'
          RETURNING version::text`,
        [holdId, ...update, input.reason, context.actorId, key, now],
      );
      const response = Object.freeze({
        holdId,
        tradingAccountId: accountId,
        status: update[0],
        resolutionKind: update[1],
        resolutionCategory: update[2],
        riskBreachId: update[4],
        version: updated.rows[0]!.version,
        resolvedAt: now.toISOString(),
      });
      const payload = {
        ...response,
        holdKind: hold.hold_kind,
        evidenceSha256: hold.evidence_sha256,
        reason: input.reason,
        actorId: context.actorId,
        sessionId: context.sessionId,
        requestId: context.requestId,
      };
      await transaction.query(
        `INSERT INTO account_events(id,trading_account_id,sequence,event_type,payload,occurred_at,created_at)
         SELECT $1,$2,COALESCE(MAX(sequence),0)+1,'AccountRiskHoldResolved',$3::jsonb,$4,$4
           FROM account_events WHERE trading_account_id=$2`,
        [randomUUID(), accountId, JSON.stringify(payload), now],
      );
      await transaction.query(
        `INSERT INTO outbox_messages(id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,attempt_count)
         VALUES($1,'AccountRiskHoldResolved','TradingAccount',$2,$3::jsonb,$4,$4,0)`,
        [randomUUID(), accountId, JSON.stringify(payload), now],
      );
      await audit(transaction, context, {
        eventType: "AccountRiskHoldResolved",
        targetType: "ACCOUNT_RISK_HOLD",
        targetId: holdId,
        reason: input.reason,
        before: summary(hold),
        after: response,
        occurredAt: now,
      });
      await transaction.query(
        `INSERT INTO idempotency_records(scope,idempotency_key,actor_type,actor_id,request_fingerprint,
           status,response_snapshot,created_at,updated_at)
         VALUES('ADMIN_RISK_HOLD_RESOLUTION',$1,'ADMIN',$2,$3,'COMPLETED',$4::jsonb,$5,$5)`,
        [key, context.actorId, fingerprint, JSON.stringify(response), now],
      );
      return { response };
    });
  }
}
