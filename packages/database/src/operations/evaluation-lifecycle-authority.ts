import { randomUUID } from "node:crypto";
import type { QueryResultRow } from "pg";
import {
  ACCOUNT_LIFECYCLE_OUTBOX_AGGREGATE_TYPE,
  ACCOUNT_LIFECYCLE_SCHEMA_VERSION,
  type AccountLifecycleEventName,
  type EvaluationQualificationStatus,
} from "@propfirm/contracts/account-lifecycle";
import type { DatabaseTransaction } from "../transactions/index.js";
import {
  readDatabaseRiskNow,
  type DbInstant,
  type LockedAccountLifecycle,
} from "./account-lifecycle-authority.js";

/**
 * PV-ROLLING-MODEL-002 Phase 6 (T08 to T11): the single writer for the evaluation qualification
 * snapshot and its status progression, the phase-handoff hold release and the final-pass
 * lifecycle completion. Modelled on `materializeSubscriptionExpiry`: every function takes an open
 * transaction, never opens one, and relies on the caller holding the lifecycle authority locks
 * (`lockLifecycleAuthority`, order in account-lifecycle-authority.ts). The database guards
 * (0061) are the final authority; nothing here sends funds or writes a floor.
 */

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function conflict(message: string): Error {
  return Object.assign(new Error(message), { code: "40001" });
}

async function insertOutbox(
  tx: DatabaseTransaction,
  input: {
    eventType: AccountLifecycleEventName;
    lifecycleId: string;
    aggregateVersion: bigint;
    operationId: string;
    correlationId: string;
    now: DbInstant;
    extra: Record<string, unknown>;
  },
): Promise<void> {
  const payload = {
    eventType: input.eventType,
    schemaVersion: ACCOUNT_LIFECYCLE_SCHEMA_VERSION,
    operationId: input.operationId,
    aggregateId: input.lifecycleId,
    aggregateVersion: input.aggregateVersion.toString(),
    correlationId: input.correlationId,
    occurredAt: input.now.text,
    ...input.extra,
  };
  await tx.query(
    `INSERT INTO outbox_messages
       (id, event_type, aggregate_type, aggregate_id, payload, created_at, available_at, attempt_count)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6::timestamptz, $6::timestamptz, 0)`,
    [
      randomUUID(),
      input.eventType,
      ACCOUNT_LIFECYCLE_OUTBOX_AGGREGATE_TYPE,
      input.lifecycleId,
      JSON.stringify(payload),
      input.now.text,
    ],
  );
}

// ---------------------------------------------------------------------------------------------
// T08
// ---------------------------------------------------------------------------------------------

export interface EvaluationQualificationInput {
  readonly attemptId: string;
  readonly modelRuleVersionId: string;
  /** Policy-derived values; the database CHECKs pin the formulas (0061). */
  readonly profitTargetPct: string;
  readonly targetBalance: string;
  readonly equity: string;
  readonly netRealizedProfit: string;
  readonly highestProfitableDayProfit: string;
  readonly consistencyLimitPct: string;
  readonly dailyLossPct: string;
  /** Provenance object: `quotes` array, `schedules` array, `safetyGates` object. */
  readonly provenance: {
    readonly quotes: readonly unknown[];
    readonly schedules: readonly unknown[];
    readonly safetyGates: Readonly<Record<string, unknown>>;
  } & Readonly<Record<string, unknown>>;
}

export type EvaluationQualificationOutcome =
  | { readonly materialized: true; readonly qualificationId: string }
  | { readonly materialized: false; readonly qualificationId: string };

interface QualificationSourceRow extends QueryResultRow {
  account_id: string;
  account_version: string;
  balance_version: string;
  rule_snapshot_version: number;
  baseline_balance: string;
  realized_balance: string;
  daily_risk_state_id: string | null;
  daily_reference: string | null;
  daily_floor: string | null;
  highest_closed_balance: string | null;
  max_loss_pct: string | null;
  maximum_floor: string | null;
  watermark_id: string | null;
  watermark_at: string | null;
}

/**
 * T08. The caller holds the lifecycle authority (account, lifecycle, subscription) and has
 * evaluated the pure policy. In one transaction: the immutable snapshot row, the ACTIVE
 * `EVALUATION_QUALIFICATION` hold (key = qualification id), the liquidation intent (generation key
 * = qualification id), status row 1 and the outbox pair. A replay (the attempt already has a
 * qualification) returns the original row untouched.
 */
export async function materializeEvaluationQualification(
  tx: DatabaseTransaction,
  lifecycle: LockedAccountLifecycle,
  input: EvaluationQualificationInput,
): Promise<EvaluationQualificationOutcome> {
  const existing = (
    await tx.query<{ id: string } & QueryResultRow>(
      "SELECT id FROM evaluation_qualifications WHERE challenge_phase_attempt_id=$1",
      [input.attemptId],
    )
  ).rows[0];
  if (existing) return { materialized: false, qualificationId: existing.id };
  if (lifecycle.state !== "OPEN") throw new Error("EVALUATION_QUALIFICATION_LIFECYCLE_NOT_OPEN");

  const source = (
    await tx.query<QualificationSourceRow>(
      `SELECT t.id AS account_id, t.version::text AS account_version,
              t.balance_version::text AS balance_version, t.rule_snapshot_version,
              t.starting_balance::text AS baseline_balance, t.balance::text AS realized_balance,
              dr.id AS daily_risk_state_id, dr.daily_reference::text AS daily_reference,
              dr.daily_floor::text AS daily_floor,
              dd.highest_balance::text AS highest_closed_balance,
              dd.rule_percent::text AS max_loss_pct, dd.current_floor::text AS maximum_floor,
              wm.id AS watermark_id,
              to_char(wm.executed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS watermark_at
         FROM challenge_phase_attempts a
         JOIN trading_accounts t ON t.id = a.trading_account_id
         LEFT JOIN LATERAL (SELECT id, daily_reference, daily_floor FROM daily_risk_states
                             WHERE trading_account_id = t.id
                             ORDER BY broker_trading_day DESC LIMIT 1) dr ON true
         LEFT JOIN drawdown_states dd
           ON dd.trading_account_id = t.id AND dd.drawdown_type = 'TRAILING_BALANCE'
         LEFT JOIN LATERAL (SELECT id, executed_at FROM trade_executions
                             WHERE trading_account_id = t.id
                             ORDER BY executed_at DESC, id DESC LIMIT 1) wm ON true
        WHERE a.id = $1 AND t.id = $2`,
      [input.attemptId, lifecycle.currentTradingAccountId],
    )
  ).rows[0];
  if (
    !source ||
    source.daily_risk_state_id === null ||
    source.daily_reference === null ||
    source.daily_floor === null ||
    source.highest_closed_balance === null ||
    source.max_loss_pct === null ||
    source.maximum_floor === null
  )
    throw new Error("EVALUATION_QUALIFICATION_RISK_EVIDENCE_MISSING");
  if (source.watermark_id === null || source.watermark_at === null)
    throw new Error("EVALUATION_QUALIFICATION_WATERMARK_MISSING");

  const now = await readDatabaseRiskNow(tx);
  const qualificationId = randomUUID();
  const provenance = JSON.stringify({ schemaVersion: 1, ...input.provenance });
  const inserted = await tx.query(
    `INSERT INTO evaluation_qualifications
       (id, challenge_phase_attempt_id, lifecycle_id, trading_account_id, model_rule_version_id,
        rule_snapshot_version, account_version, balance_version, baseline_balance, profit_target_pct,
        target_balance, realized_balance, equity, net_realized_profit, highest_profitable_day_profit,
        consistency_limit_pct, daily_risk_state_id, daily_reference, daily_loss_pct, daily_floor,
        highest_closed_balance, max_loss_pct, maximum_floor, execution_watermark_execution_id,
        execution_watermark_at, provenance, provenance_sha256, qualified_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,
             $24,$25,$26::jsonb, encode(sha256(convert_to(($26::jsonb)::text, 'UTF8')), 'hex'), $27::timestamptz)
     ON CONFLICT (challenge_phase_attempt_id) DO NOTHING`,
    [
      qualificationId,
      input.attemptId,
      lifecycle.id,
      source.account_id,
      input.modelRuleVersionId,
      source.rule_snapshot_version,
      source.account_version,
      source.balance_version,
      source.baseline_balance,
      input.profitTargetPct,
      input.targetBalance,
      source.realized_balance,
      input.equity,
      input.netRealizedProfit,
      input.highestProfitableDayProfit,
      input.consistencyLimitPct,
      source.daily_risk_state_id,
      source.daily_reference,
      input.dailyLossPct,
      source.daily_floor,
      source.highest_closed_balance,
      source.max_loss_pct,
      source.maximum_floor,
      source.watermark_id,
      source.watermark_at,
      provenance,
      now.text,
    ],
  );
  if (inserted.rowCount !== 1) {
    const raced = (
      await tx.query<{ id: string } & QueryResultRow>(
        "SELECT id FROM evaluation_qualifications WHERE challenge_phase_attempt_id=$1",
        [input.attemptId],
      )
    ).rows[0];
    if (!raced) throw conflict("EVALUATION_QUALIFICATION_RACE");
    return { materialized: false, qualificationId: raced.id };
  }

  const hold = await tx.query<{ id: string } & QueryResultRow>(
    `INSERT INTO account_lifecycle_holds
       (id, lifecycle_id, reason, source_operation_key, status, version)
     VALUES ($1, $2, 'EVALUATION_QUALIFICATION', $3, 'ACTIVE', 0)
     RETURNING id`,
    [randomUUID(), lifecycle.id, qualificationId],
  );
  const holdId = hold.rows[0]?.id;
  if (!holdId) throw conflict("EVALUATION_QUALIFICATION_HOLD_MISSING");
  const intent = await tx.query<{ id: string } & QueryResultRow>(
    `INSERT INTO account_liquidation_intents
       (id, lifecycle_id, trading_account_id, cause, source_generation_key, required_at, state,
        available_at, attempts, version)
     VALUES ($1, $2, $3, 'EVALUATION_QUALIFICATION', $4, $5::timestamptz, 'REQUIRED',
             $5::timestamptz, 0, 0)
     RETURNING id`,
    [randomUUID(), lifecycle.id, source.account_id, qualificationId, now.text],
  );
  const intentId = intent.rows[0]?.id;
  if (!intentId) throw conflict("EVALUATION_QUALIFICATION_INTENT_MISSING");
  await tx.query(
    `INSERT INTO evaluation_qualification_reconciliations
       (id, qualification_id, sequence, status, liquidation_intent_id)
     VALUES ($1, $2, 1, 'QUALIFIED_PENDING_LIQUIDATION', $3)`,
    [randomUUID(), qualificationId, intentId],
  );

  const correlationId = `qualification:${qualificationId}`;
  const extra = {
    tradingAccountId: source.account_id,
    attemptId: input.attemptId,
    qualificationId,
    cause: "EVALUATION_QUALIFICATION",
    generationKey: qualificationId,
  };
  await insertOutbox(tx, {
    eventType: "EvaluationQualified",
    lifecycleId: lifecycle.id,
    aggregateVersion: lifecycle.version,
    operationId: qualificationId,
    correlationId,
    now,
    extra: { ...extra, holdId },
  });
  await insertOutbox(tx, {
    eventType: "AccountLiquidationRequired",
    lifecycleId: lifecycle.id,
    aggregateVersion: lifecycle.version,
    operationId: intentId,
    correlationId,
    now,
    extra,
  });
  return { materialized: true, qualificationId };
}

// ---------------------------------------------------------------------------------------------
// T09
// ---------------------------------------------------------------------------------------------

export type QualificationReconciliationInput =
  | {
      readonly qualificationId: string;
      readonly status: "RECONCILED";
      readonly preLiquidationBalance: string;
      readonly postLiquidationBalance: string;
      readonly attributionEvidence: Readonly<Record<string, unknown>>;
    }
  | {
      readonly qualificationId: string;
      readonly status: "REVIEW_REQUIRED" | "RISK_BLOCKED";
      readonly reasonCode: string;
    };

export interface QualificationReconciliationOutcome {
  readonly appended: boolean;
  readonly status: EvaluationQualificationStatus;
  readonly sequence: number;
}

/**
 * Appends the next status row of a qualification (sequence = latest + 1, same liquidation intent).
 * Idempotent: when the latest status already equals the requested one nothing is written. The
 * caller holds the lifecycle lock, so the sequence is single-writer. `RECONCILED` also emits
 * `EvaluationLiquidationReconciled`; the database trigger refuses it unless the intent is
 * RECONCILED.
 */
export async function appendQualificationReconciliation(
  tx: DatabaseTransaction,
  lifecycle: LockedAccountLifecycle,
  input: QualificationReconciliationInput,
): Promise<QualificationReconciliationOutcome> {
  const latest = (
    await tx.query<
      {
        sequence: number;
        status: EvaluationQualificationStatus;
        liquidation_intent_id: string;
        attempt_id: string;
      } & QueryResultRow
    >(
      `SELECT r.sequence, r.status, r.liquidation_intent_id, q.challenge_phase_attempt_id AS attempt_id
         FROM evaluation_qualification_reconciliations r
         JOIN evaluation_qualifications q ON q.id = r.qualification_id
        WHERE r.qualification_id = $1 AND q.lifecycle_id = $2
        ORDER BY r.sequence DESC LIMIT 1`,
      [input.qualificationId, lifecycle.id],
    )
  ).rows[0];
  if (!latest) throw new Error("EVALUATION_QUALIFICATION_NOT_FOUND");
  if (latest.status === input.status)
    return { appended: false, status: latest.status, sequence: latest.sequence };
  const now = await readDatabaseRiskNow(tx);
  if (input.status === "RECONCILED") {
    await tx.query(
      `INSERT INTO evaluation_qualification_reconciliations
         (id, qualification_id, sequence, status, liquidation_intent_id, pre_liquidation_balance,
          post_liquidation_balance, attribution_evidence)
       VALUES ($1, $2, $3, 'RECONCILED', $4, $5, $6, $7::jsonb)`,
      [
        randomUUID(),
        input.qualificationId,
        latest.sequence + 1,
        latest.liquidation_intent_id,
        input.preLiquidationBalance,
        input.postLiquidationBalance,
        JSON.stringify(input.attributionEvidence),
      ],
    );
    await insertOutbox(tx, {
      eventType: "EvaluationLiquidationReconciled",
      lifecycleId: lifecycle.id,
      aggregateVersion: lifecycle.version,
      operationId: input.qualificationId,
      correlationId: `qualification:${input.qualificationId}`,
      now,
      extra: {
        tradingAccountId: lifecycle.currentTradingAccountId,
        attemptId: latest.attempt_id,
        qualificationId: input.qualificationId,
        intentId: latest.liquidation_intent_id,
      },
    });
  } else {
    await tx.query(
      `INSERT INTO evaluation_qualification_reconciliations
         (id, qualification_id, sequence, status, liquidation_intent_id, reason_code)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        randomUUID(),
        input.qualificationId,
        latest.sequence + 1,
        input.status,
        latest.liquidation_intent_id,
        input.reasonCode,
      ],
    );
  }
  return { appended: true, status: input.status, sequence: latest.sequence + 1 };
}

// ---------------------------------------------------------------------------------------------
// T10 hold release and T11 completion
// ---------------------------------------------------------------------------------------------

/**
 * T10 (OI-6): releases the `EVALUATION_QUALIFICATION` hold of one qualification, as SYSTEM, with
 * no coverage test: a lapsed subscription is a separate `SUBSCRIPTION_EXPIRY` hold and gate. The
 * database guard still requires the qualification's intent to be RECONCILED. Idempotent.
 */
export async function releaseEvaluationQualificationHold(
  tx: DatabaseTransaction,
  lifecycle: LockedAccountLifecycle,
  input: { qualificationId: string; operationId?: string },
): Promise<{ released: boolean }> {
  const operationId = input.operationId ?? randomUUID();
  if (!UUID_PATTERN.test(operationId) || !UUID_PATTERN.test(input.qualificationId))
    throw new Error("LIFECYCLE_HOLD_OPERATION_ID_INVALID");
  const hold = (
    await tx.query<{ id: string; version: string } & QueryResultRow>(
      `SELECT id, version::text AS version FROM account_lifecycle_holds
        WHERE lifecycle_id=$1 AND reason='EVALUATION_QUALIFICATION' AND source_operation_key=$2
          AND status='ACTIVE'`,
      [lifecycle.id, input.qualificationId],
    )
  ).rows[0];
  if (!hold) return { released: false };
  const updated = await tx.query(
    `UPDATE account_lifecycle_holds
        SET status='RELEASED', release_actor_type='SYSTEM', release_operation_id=$3::uuid,
            version=version+1
      WHERE id=$1 AND status='ACTIVE' AND version=$2::bigint`,
    [hold.id, hold.version, operationId],
  );
  if (updated.rowCount !== 1) throw conflict("LIFECYCLE_HOLD_VERSION_CONFLICT");
  return { released: true };
}

/** T10: outbox `EvaluationPhaseAdvanced` in the lifecycle event shape. Writes nothing else. */
export async function recordEvaluationPhaseAdvanced(
  tx: DatabaseTransaction,
  lifecycle: LockedAccountLifecycle,
  input: {
    previousAttemptId: string;
    previousTradingAccountId: string;
    attemptId: string;
    tradingAccountId: string;
    phaseNumber: number;
    qualificationId: string;
  },
): Promise<void> {
  const now = await readDatabaseRiskNow(tx);
  await insertOutbox(tx, {
    eventType: "EvaluationPhaseAdvanced",
    lifecycleId: lifecycle.id,
    aggregateVersion: lifecycle.version,
    operationId: input.attemptId,
    correlationId: `phase-advance:${input.attemptId}`,
    now,
    extra: { ...input },
  });
}

/**
 * T11: the final pass completes the evaluation lifecycle. Requires OPEN and every duty RECONCILED
 * (the database trigger also requires it). `COMPLETED` ends trade access through the existing
 * gate; grants, the subscription row and `paid_through` are not touched (D5: no paid time
 * transfers to the Funded account). Idempotent for an already COMPLETED lifecycle.
 */
export async function completeAccountLifecycle(
  tx: DatabaseTransaction,
  lifecycle: LockedAccountLifecycle,
): Promise<{ completed: boolean; version: bigint }> {
  if (lifecycle.state === "COMPLETED") return { completed: false, version: lifecycle.version };
  if (lifecycle.scope !== "EVALUATION")
    throw new Error("ACCOUNT_LIFECYCLE_COMPLETION_SCOPE_INVALID");
  if (lifecycle.state !== "OPEN") throw new Error("ACCOUNT_LIFECYCLE_NOT_OPEN");
  const unreconciled = await tx.query(
    "SELECT 1 FROM account_liquidation_intents WHERE lifecycle_id=$1 AND state<>'RECONCILED' LIMIT 1",
    [lifecycle.id],
  );
  if (unreconciled.rowCount) throw new Error("ACCOUNT_LIFECYCLE_COMPLETION_UNRECONCILED");
  const now = await readDatabaseRiskNow(tx);
  const row = (
    await tx.query<{ version: string } & QueryResultRow>(
      `UPDATE account_lifecycles
          SET state='COMPLETED', completed_at=$2::timestamptz, version=version+1
        WHERE id=$1 AND state='OPEN' AND version=$3::bigint
        RETURNING version::text AS version`,
      [lifecycle.id, now.text, lifecycle.version.toString()],
    )
  ).rows[0];
  if (!row) throw conflict("LIFECYCLE_VERSION_CONFLICT");
  return { completed: true, version: BigInt(row.version) };
}
