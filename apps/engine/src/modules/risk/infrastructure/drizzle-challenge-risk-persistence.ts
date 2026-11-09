import { randomUUID } from "node:crypto";
import {
  DAILY_REFERENCE_MODES,
  type DailyReferenceMode,
} from "@propfirm/shared/challenge-products";
import { decimalFromString } from "@propfirm/shared/decimal";
import {
  assertAccountDayWrite,
  setBalanceMutationSource,
  withTransaction,
  type DatabaseClient,
  type DatabaseTransaction,
  type QueryResultRow,
} from "@propfirm/database";
import {
  ChallengeRiskError,
  type AppendDailyRiskStateResult,
  type ChallengeBreachFinalizationResult,
  type ChallengeDailyRiskStatePersistencePort,
  type ChallengeLiquidationSettlementProof,
  type ChallengeNewsBreachEvidence,
  type ChallengeRiskBreachEvidence,
  type ChallengeTerminalBreachPersistencePort,
  type ChallengeTerminalBreachRecord,
  type ClaimChallengeTerminalBreachInput,
  type ClaimChallengeTerminalBreachResult,
  type DailyRiskStateRecord,
  type RecoverableChallengeBreach,
  type TrailingDrawdownState,
} from "../application/index.js";
import {
  CHALLENGE_NEWS_RULE_ID,
  failureClassification,
  dailyFloorForMode,
  terminalRiskBreachKey,
  type ChallengeBreachEvaluation,
} from "../domain/index.js";
import { terminateLifecycleForRiskBreach } from "./lifecycle-risk-termination.js";

interface DailyRow extends Record<string, unknown> {
  readonly id: string;
  readonly trading_account_id: string;
  readonly broker_trading_day: string;
  readonly reference_balance: string;
  readonly reference_equity: string;
  readonly daily_reference: string;
  readonly daily_floor: string;
  readonly reference_source: "STARTING_BALANCE" | "EOD_MAX";
  readonly captured_at: Date;
  readonly rule_snapshot_version: number;
}

interface DrawdownRow extends Record<string, unknown> {
  readonly trading_account_id: string;
  readonly highest_balance: string;
  readonly current_floor: string;
  readonly rule_percent: string;
  readonly updated_at: Date;
  readonly version: string | bigint;
}

interface BreachRow extends Record<string, unknown> {
  readonly id: string;
  readonly trading_account_id: string;
  readonly lifecycle_version: string | bigint;
  readonly breach_key: string;
  readonly rule_type: string;
  readonly status: "CLAIMED" | "PROCESSING" | "FINALIZED" | "CORRECTED";
  readonly evidence: ChallengeRiskBreachEvidence | ChallengeNewsBreachEvidence;
  readonly detected_at: Date;
  readonly finalized_at: Date | null;
}

interface LifecycleRow extends Record<string, unknown> {
  readonly challenge_id: string;
  readonly challenge_status: string;
  readonly challenge_version: string | bigint;
  readonly phase_id: string;
  readonly phase_status: string;
  readonly attempt_id: string;
  readonly attempt_status: string;
  readonly attempt_version: string | bigint;
  readonly account_status: string;
  readonly account_version: string | bigint;
  readonly purpose: string;
}

interface RecoveryRow extends BreachRow, LifecycleRow {}

const DAILY_SELECT = `
SELECT id, trading_account_id, broker_trading_day::text AS broker_trading_day,
       reference_balance, reference_equity, daily_reference, daily_floor, reference_source,
       captured_at, rule_snapshot_version
  FROM daily_risk_states`;

const BREACH_SELECT = `
SELECT id, trading_account_id, lifecycle_version, breach_key, rule_type, status, evidence,
       detected_at, finalized_at
  FROM risk_breaches`;

const LIFECYCLE_SELECT = `
SELECT c.id AS challenge_id, c.status AS challenge_status, c.version AS challenge_version,
       p.id AS phase_id, p.status AS phase_status,
       a.id AS attempt_id, a.status AS attempt_status, a.version AS attempt_version,
       t.status AS account_status, t.version AS account_version, t.purpose
  FROM trading_accounts t
  JOIN challenge_phase_attempts a ON a.trading_account_id = t.id
  JOIN challenge_phases p ON p.id = a.challenge_phase_id
  JOIN challenges c ON c.id = p.challenge_id`;

function toBigInt(value: string | bigint): bigint {
  return typeof value === "bigint" ? value : BigInt(value);
}

function dailyRecord(row: DailyRow): DailyRiskStateRecord {
  return {
    id: row.id,
    tradingAccountId: row.trading_account_id,
    brokerTradingDay: row.broker_trading_day,
    referenceBalance: row.reference_balance,
    referenceEquity: row.reference_equity,
    dailyReference: row.daily_reference,
    dailyFloor: row.daily_floor,
    referenceSource: row.reference_source,
    capturedAt: row.captured_at,
    ruleSnapshotVersion: row.rule_snapshot_version,
  };
}

function sameMoney(left: string, right: string): boolean {
  return decimalFromString(left).equals(decimalFromString(right));
}

function sameDailyEvidence(
  existing: DailyRiskStateRecord,
  proposed: DailyRiskStateRecord,
): boolean {
  return (
    existing.tradingAccountId === proposed.tradingAccountId &&
    existing.brokerTradingDay === proposed.brokerTradingDay &&
    sameMoney(existing.referenceBalance, proposed.referenceBalance) &&
    sameMoney(existing.referenceEquity, proposed.referenceEquity) &&
    sameMoney(existing.dailyReference, proposed.dailyReference) &&
    sameMoney(existing.dailyFloor, proposed.dailyFloor) &&
    existing.referenceSource === proposed.referenceSource &&
    existing.capturedAt.getTime() === proposed.capturedAt.getTime() &&
    existing.ruleSnapshotVersion === proposed.ruleSnapshotVersion
  );
}

function drawdownRecord(row: DrawdownRow): TrailingDrawdownState {
  return {
    tradingAccountId: row.trading_account_id,
    highestBalance: row.highest_balance,
    currentFloor: row.current_floor,
    rulePercent: row.rule_percent,
    updatedAt: row.updated_at,
    version: toBigInt(row.version),
  };
}

function breachRecord(row: BreachRow): ChallengeTerminalBreachRecord {
  return {
    riskBreachId: row.id,
    tradingAccountId: row.trading_account_id,
    lifecycleVersion: toBigInt(row.lifecycle_version),
    breachKey: row.breach_key,
    ruleType: row.rule_type,
    status: row.status,
    evidence: row.evidence,
    detectedAt: row.detected_at,
    finalizedAt: row.finalized_at,
  };
}

function exactlySameRules(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function canonicalTimestamp(value: string, field: string): number {
  try {
    const parsed = new Date(value);
    if (parsed.toISOString() !== value) throw new Error("Timestamp is not canonical");
    return parsed.getTime();
  } catch {
    throw new ChallengeRiskError(
      "CHALLENGE_BREACH_EVIDENCE_INVALID",
      `${field} must be a canonical ISO timestamp`,
    );
  }
}

function validateOptionalTimestamp(value: string | undefined, field: string): void {
  if (value === undefined) return;
  canonicalTimestamp(value, field);
}

function requireEvidenceText(value: string | undefined, field: string): void {
  if (value === undefined || value.trim().length === 0) {
    throw new ChallengeRiskError("CHALLENGE_BREACH_EVIDENCE_INVALID", `${field} is required`);
  }
}

function validateRiskEvidence(
  evaluation: ChallengeBreachEvaluation,
  evidence: ChallengeRiskBreachEvidence,
): void {
  if (!exactlySameRules(evaluation.triggeredRuleIds, evidence.triggeredRuleIds)) {
    throw new ChallengeRiskError(
      "CHALLENGE_BREACH_EVIDENCE_INVALID",
      "Breach evidence rule identifiers do not match the evaluation",
    );
  }
  if (evidence.ruleSnapshotVersion < 1 || evidence.brokerTradingDay.length === 0) {
    throw new ChallengeRiskError(
      "CHALLENGE_BREACH_EVIDENCE_INVALID",
      "Breach evidence requires a rule snapshot version and broker trading day",
    );
  }
  decimalFromString(evidence.observedBalance);
  decimalFromString(evidence.observedEquity);
  if (evidence.previousEquity !== undefined) {
    decimalFromString(evidence.previousEquity);
  }
  if (evidence.daily !== undefined) {
    decimalFromString(evidence.daily.dailyReference);
    decimalFromString(evidence.daily.dailyFloor);
  }
  if (evidence.drawdown !== undefined) {
    decimalFromString(evidence.drawdown.highestBalance);
    decimalFromString(evidence.drawdown.trailingFloor);
  }
  validateOptionalTimestamp(evidence.evaluationTimestamp, "evaluationTimestamp");
  validateOptionalTimestamp(evidence.quoteTimestamp, "quoteTimestamp");
  if (evaluation.type === "DAILY_LOSS" && evidence.daily === undefined) {
    throw new ChallengeRiskError(
      "CHALLENGE_BREACH_EVIDENCE_INVALID",
      "Daily Loss evidence is required",
    );
  }
  if (evaluation.type === "MAX_DRAWDOWN" && evidence.drawdown === undefined) {
    throw new ChallengeRiskError(
      "CHALLENGE_BREACH_EVIDENCE_INVALID",
      "Maximum drawdown evidence is required",
    );
  }
  if (
    evaluation.type === "MULTIPLE" &&
    (evidence.daily === undefined || evidence.drawdown === undefined)
  ) {
    throw new ChallengeRiskError(
      "CHALLENGE_BREACH_EVIDENCE_INVALID",
      "Multiple terminal-risk evidence requires both threshold states",
    );
  }
}

function validateClaim(input: ClaimChallengeTerminalBreachInput): void {
  validateRiskEvidence(input.evaluation, input.evidence);
}

const NEWS_ACTION_TYPES = new Set<ChallengeNewsBreachEvidence["actionType"]>([
  "OPEN_TRADE",
  "MANUAL_CLOSE",
  "MODIFY_SL_TP",
  "PLACE_PENDING",
  "CANCEL_PENDING",
  "PENDING_EXECUTION",
  "AUTOMATIC_SL_TP",
  "NEWS_WINDOW_ONSET",
]);

function validateNewsEvidence(evidence: ChallengeNewsBreachEvidence): void {
  if (
    evidence.causeType !== "NEWS_RULE" ||
    !exactlySameRules(evidence.triggeredRuleIds, [CHALLENGE_NEWS_RULE_ID]) ||
    evidence.impact !== "HIGH" ||
    !Number.isInteger(evidence.strikeLimit) ||
    evidence.strikeLimit < 1 ||
    evidence.strikeLimit > 10 ||
    evidence.violationNumber !== evidence.strikeLimit ||
    evidence.ruleSnapshotVersion < 1 ||
    !NEWS_ACTION_TYPES.has(evidence.actionType)
  ) {
    throw new ChallengeRiskError(
      "CHALLENGE_BREACH_EVIDENCE_INVALID",
      "NEWS-010 evidence discriminant is invalid",
    );
  }
  requireEvidenceText(evidence.economicEventId, "economicEventId");
  requireEvidenceText(evidence.logicalActionId, "logicalActionId");
  requireEvidenceText(evidence.eventKey, "eventKey");
  for (const [field, value] of [
    ["provider", evidence.provider],
    ["providerEventId", evidence.providerEventId],
    ["title", evidence.title],
    ["currency", evidence.currency],
    ["symbol", evidence.symbol],
    ["relatedOrderId", evidence.relatedOrderId],
    ["relatedExecutionId", evidence.relatedExecutionId],
  ] as const) {
    if (value !== undefined) requireEvidenceText(value, field);
  }
  const scheduledAt = canonicalTimestamp(evidence.scheduledAt, "scheduledAt");
  const windowStart = canonicalTimestamp(evidence.windowStart, "windowStart");
  const windowEnd = canonicalTimestamp(evidence.windowEnd, "windowEnd");
  const occurredAt = canonicalTimestamp(evidence.occurredAt, "occurredAt");
  if (
    windowStart > scheduledAt ||
    scheduledAt > windowEnd ||
    occurredAt < windowStart ||
    occurredAt > windowEnd
  ) {
    throw new ChallengeRiskError(
      "CHALLENGE_BREACH_EVIDENCE_INVALID",
      "NEWS-010 timestamps do not describe a restricted action window",
    );
  }
}

function thresholdColumns(
  evaluation: ChallengeBreachEvaluation,
  evidence: ChallengeRiskBreachEvidence,
): {
  readonly threshold: string | null;
  readonly reference: string | null;
} {
  if (evaluation.type === "DAILY_LOSS") {
    return {
      threshold: evidence.daily?.dailyFloor ?? null,
      reference: evidence.daily?.dailyReference ?? null,
    };
  }
  if (evaluation.type === "MAX_DRAWDOWN") {
    return {
      threshold: evidence.drawdown?.trailingFloor ?? null,
      reference: evidence.drawdown?.highestBalance ?? null,
    };
  }
  return { threshold: null, reference: null };
}

async function existingBreach(
  transaction: DatabaseTransaction,
  where: string,
  value: string,
): Promise<BreachRow | undefined> {
  const result = await transaction.query<BreachRow>(`${BREACH_SELECT} WHERE ${where} = $1`, [
    value,
  ]);
  return result.rows[0];
}

/** Account -> challenge -> phase -> attempt -> breach. Discover without locks,
 * lock each authority separately, then revalidate the complete relationship. */
async function lockChallengeLifecycle(
  transaction: DatabaseTransaction,
  accountId: string,
): Promise<LifecycleRow | undefined> {
  await transaction.query("SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE", [accountId]);
  const discovered = await transaction.query<LifecycleRow>(`${LIFECYCLE_SELECT} WHERE t.id=$1`, [
    accountId,
  ]);
  if (discovered.rows.length > 1)
    throw new ChallengeRiskError("CHALLENGE_RISK_NOT_ELIGIBLE", "Ambiguous challenge relationship");
  const d = discovered.rows[0];
  if (d === undefined) return undefined;
  await transaction.query("SELECT id FROM challenges WHERE id=$1 FOR UPDATE", [d.challenge_id]);
  await transaction.query("SELECT id FROM challenge_phases WHERE id=$1 FOR UPDATE", [d.phase_id]);
  await transaction.query("SELECT id FROM challenge_phase_attempts WHERE id=$1 FOR UPDATE", [
    d.attempt_id,
  ]);
  const locked = await transaction.query<LifecycleRow>(`${LIFECYCLE_SELECT} WHERE t.id=$1`, [
    accountId,
  ]);
  const l = locked.rows[0];
  if (
    l === undefined ||
    locked.rows.length !== 1 ||
    l.challenge_id !== d.challenge_id ||
    l.phase_id !== d.phase_id ||
    l.attempt_id !== d.attempt_id
  )
    throw new ChallengeRiskError(
      "CHALLENGE_RISK_NOT_ELIGIBLE",
      "Challenge relationship changed during locking",
    );
  return l;
}

async function appendOutbox(
  transaction: DatabaseTransaction,
  input: {
    readonly eventType: "RiskBreachClaimed" | "ChallengeFailed";
    readonly aggregateType: "RiskBreach" | "Challenge";
    readonly aggregateId: string;
    readonly payload: Record<string, unknown>;
    readonly occurredAt: Date;
  },
): Promise<void> {
  await transaction.query(
    `INSERT INTO outbox_messages
       (id, event_type, aggregate_type, aggregate_id, payload, created_at, available_at,
        published_at, attempt_count)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, $6, NULL, 0)`,
    [
      randomUUID(),
      input.eventType,
      input.aggregateType,
      input.aggregateId,
      JSON.stringify(input.payload),
      input.occurredAt,
    ],
  );
}

interface TransactionalChallengeTerminalBreachBase {
  readonly riskBreachId: string;
  readonly tradingAccountId: string;
  readonly lifecycleVersion: bigint;
  readonly detectedAt: Date;
}

export type TransactionalChallengeTerminalBreachInput =
  | (TransactionalChallengeTerminalBreachBase & {
      readonly kind: "RISK_FLOOR";
      readonly evaluation: ChallengeBreachEvaluation;
      readonly evidence: ChallengeRiskBreachEvidence;
    })
  | (TransactionalChallengeTerminalBreachBase & {
      readonly kind: "NEWS_RULE";
      readonly evidence: ChallengeNewsBreachEvidence;
      readonly observedBalance: string;
      readonly observedEquity: string;
    });

interface ResolvedTerminalBreachCause {
  readonly ruleType: string;
  readonly triggeredRuleIds: readonly string[];
  readonly evidence: ChallengeRiskBreachEvidence | ChallengeNewsBreachEvidence;
  readonly observedBalance: string;
  readonly observedEquity: string;
  readonly previousEquity: string | null;
  readonly threshold: string | null;
  readonly referenceValue: string | null;
}

function resolveTerminalBreachCause(
  input: TransactionalChallengeTerminalBreachInput,
): ResolvedTerminalBreachCause {
  if (input.kind === "RISK_FLOOR") {
    validateRiskEvidence(input.evaluation, input.evidence);
    const columns = thresholdColumns(input.evaluation, input.evidence);
    return {
      ruleType: failureClassification(input.evaluation),
      triggeredRuleIds: input.evaluation.triggeredRuleIds,
      evidence: input.evidence,
      observedBalance: input.evidence.observedBalance,
      observedEquity: input.evidence.observedEquity,
      previousEquity: input.evidence.previousEquity ?? null,
      threshold: columns.threshold,
      referenceValue: columns.reference,
    };
  }
  validateNewsEvidence(input.evidence);
  if (
    !Number.isFinite(input.detectedAt.getTime()) ||
    input.detectedAt.toISOString() !== input.evidence.occurredAt
  ) {
    throw new ChallengeRiskError(
      "CHALLENGE_BREACH_EVIDENCE_INVALID",
      "NEWS-010 detectedAt must match the authoritative action timestamp",
    );
  }
  decimalFromString(input.observedBalance);
  decimalFromString(input.observedEquity);
  return {
    ruleType: CHALLENGE_NEWS_RULE_ID,
    triggeredRuleIds: [CHALLENGE_NEWS_RULE_ID],
    evidence: input.evidence,
    observedBalance: input.observedBalance,
    observedEquity: input.observedEquity,
    previousEquity: null,
    threshold: null,
    referenceValue: null,
  };
}

/** The one transaction-bound Day-15 terminal breach claim state machine. */
export async function claimChallengeTerminalBreachInTransaction(
  transaction: DatabaseTransaction,
  input: TransactionalChallengeTerminalBreachInput,
): Promise<ClaimChallengeTerminalBreachResult> {
  const cause = resolveTerminalBreachCause(input);
  const breachKey = terminalRiskBreachKey(input.tradingAccountId, input.lifecycleVersion);
  const replay = await existingBreach(transaction, "breach_key", breachKey);
  if (replay !== undefined) return { breach: breachRecord(replay), claimed: false };

  const lifecycle = await lockChallengeLifecycle(transaction, input.tradingAccountId);
  if (lifecycle === undefined) {
    throw new ChallengeRiskError("CHALLENGE_RISK_NOT_ELIGIBLE", "Challenge account was not found");
  }
  if (lifecycle.account_status !== "ACTIVE") {
    const claimed = await existingBreach(transaction, "trading_account_id", input.tradingAccountId);
    if (claimed !== undefined) return { breach: breachRecord(claimed), claimed: false };
  }
  if (
    lifecycle.purpose !== "CHALLENGE" ||
    lifecycle.account_status !== "ACTIVE" ||
    lifecycle.attempt_status !== "ACTIVE" ||
    lifecycle.phase_status !== "ACTIVE" ||
    lifecycle.challenge_status !== "ACTIVE" ||
    toBigInt(lifecycle.account_version) !== input.lifecycleVersion
  ) {
    throw new ChallengeRiskError(
      "CHALLENGE_RISK_NOT_ELIGIBLE",
      "Challenge lifecycle is not eligible for a terminal-risk claim",
    );
  }

  const account = await transaction.query(
    `UPDATE trading_accounts
        SET status = 'BREACH_PROCESSING', lock_reason = 'CHALLENGE_TERMINAL_RISK',
            updated_at = $3, version = version + 1
      WHERE id = $1 AND status = 'ACTIVE' AND version = $2`,
    [input.tradingAccountId, input.lifecycleVersion.toString(), input.detectedAt],
  );
  if (account.rowCount !== 1) {
    throw new ChallengeRiskError(
      "CHALLENGE_RISK_NOT_ELIGIBLE",
      "Challenge account changed during terminal-risk claim",
    );
  }

  await transaction.query(
    `INSERT INTO risk_breaches
       (id, trading_account_id, lifecycle_version, breach_key, profile_type, rule_type,
        threshold, reference_value, observed_balance, observed_equity, previous_equity,
        evidence, status, detected_at, finalized_at, created_at)
     VALUES ($1, $2, $3, $4, 'CHALLENGE', $5, $6, $7, $8, $9, $10,
             $11::jsonb, 'CLAIMED', $12, NULL, $12)`,
    [
      input.riskBreachId,
      input.tradingAccountId,
      input.lifecycleVersion.toString(),
      breachKey,
      cause.ruleType,
      cause.threshold,
      cause.referenceValue,
      cause.observedBalance,
      cause.observedEquity,
      cause.previousEquity,
      JSON.stringify(cause.evidence),
      input.detectedAt,
    ],
  );
  await appendOutbox(transaction, {
    eventType: "RiskBreachClaimed",
    aggregateType: "RiskBreach",
    aggregateId: input.riskBreachId,
    payload: {
      riskBreachId: input.riskBreachId,
      tradingAccountId: input.tradingAccountId,
      lifecycleVersion: input.lifecycleVersion.toString(),
      triggeredRuleIds: cause.triggeredRuleIds,
      detectedAt: input.detectedAt.toISOString(),
    },
    occurredAt: input.detectedAt,
  });
  // Lifecycle terminal claim (Hook A): inert without a mapping; never fails the breach claim.
  await terminateLifecycleForRiskBreach(transaction, input.tradingAccountId);
  const inserted = await existingBreach(transaction, "id", input.riskBreachId);
  if (inserted === undefined) {
    throw new ChallengeRiskError("CHALLENGE_BREACH_NOT_FOUND", "Claimed breach is missing");
  }
  return { breach: breachRecord(inserted), claimed: true };
}

export class DrizzleChallengeRiskPersistence
  implements ChallengeDailyRiskStatePersistencePort, ChallengeTerminalBreachPersistencePort
{
  constructor(private readonly database: DatabaseClient) {}

  appendCanonicalState(state: DailyRiskStateRecord): Promise<AppendDailyRiskStateResult> {
    return withTransaction(this.database.pool, async (transaction) => {
      const account = await transaction.query<
        { mode: string | null; starting_balance: string } & QueryResultRow
      >(
        `SELECT rule_snapshot->>'dailyReferenceMode' AS mode, starting_balance::text
           FROM trading_accounts WHERE id=$1 AND purpose='CHALLENGE' FOR UPDATE`,
        [state.tradingAccountId],
      );
      const mode: DailyReferenceMode =
        account.rows[0]?.mode === DAILY_REFERENCE_MODES.EQUITY
          ? DAILY_REFERENCE_MODES.EQUITY
          : DAILY_REFERENCE_MODES.CLOSED_BALANCE;
      const drawdownResult = await transaction.query<DrawdownRow>(
        `SELECT trading_account_id,highest_balance,current_floor,rule_percent,updated_at,version
           FROM drawdown_states
          WHERE trading_account_id=$1 AND drawdown_type='TRAILING_BALANCE'
          FOR UPDATE`,
        [state.tradingAccountId],
      );
      const drawdown = drawdownResult.rows[0];
      if (
        drawdown !== undefined &&
        decimalFromString(state.referenceBalance).greaterThan(drawdown.highest_balance)
      ) {
        await transaction.query(
          `UPDATE drawdown_states
              SET highest_balance=$2,current_floor=$3,updated_at=$4,version=version+1
            WHERE trading_account_id=$1 AND drawdown_type='TRAILING_BALANCE'`,
          [
            state.tradingAccountId,
            state.referenceBalance,
            dailyFloorForMode(
              mode,
              state.referenceBalance,
              account.rows[0]?.starting_balance ?? state.referenceBalance,
              drawdown.rule_percent,
            ),
            state.capturedAt,
          ],
        );
      }
      const inserted = await transaction.query(
        `INSERT INTO daily_risk_states
           (id, trading_account_id, broker_trading_day, reference_balance, reference_equity,
            daily_reference, daily_floor, reference_source, captured_at, rule_snapshot_version)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (trading_account_id, broker_trading_day) DO NOTHING`,
        [
          state.id,
          state.tradingAccountId,
          state.brokerTradingDay,
          state.referenceBalance,
          state.referenceEquity,
          state.dailyReference,
          state.dailyFloor,
          state.referenceSource,
          state.capturedAt,
          state.ruleSnapshotVersion,
        ],
      );
      const selected = await transaction.query<DailyRow>(
        `${DAILY_SELECT} WHERE trading_account_id = $1 AND broker_trading_day = $2`,
        [state.tradingAccountId, state.brokerTradingDay],
      );
      const row = selected.rows[0];
      if (row === undefined) {
        throw new ChallengeRiskError("DAILY_RISK_STATE_CONFLICT", "Daily risk state is missing");
      }
      const persisted = dailyRecord(row);
      if (!sameDailyEvidence(persisted, state)) {
        throw new ChallengeRiskError(
          "DAILY_RISK_STATE_CONFLICT",
          "Canonical daily risk evidence already exists with different values",
        );
      }
      const currentDrawdown = await transaction.query<DrawdownRow>(
        `SELECT trading_account_id,highest_balance,current_floor,rule_percent,updated_at,version
           FROM drawdown_states
          WHERE trading_account_id=$1 AND drawdown_type='TRAILING_BALANCE'`,
        [state.tradingAccountId],
      );
      const current = currentDrawdown.rows[0];
      if (current === undefined) {
        throw new ChallengeRiskError(
          "DRAWDOWN_STATE_NOT_FOUND",
          "Trailing drawdown state is missing",
        );
      }
      return {
        state: persisted,
        drawdown: drawdownRecord(current),
        replayed: inserted.rowCount === 0,
      };
    });
  }

  async loadTrailingState(tradingAccountId: string): Promise<TrailingDrawdownState> {
    const result = await this.database.query<DrawdownRow>(
      `SELECT trading_account_id, highest_balance, current_floor, rule_percent, updated_at, version
         FROM drawdown_states
        WHERE trading_account_id = $1 AND drawdown_type = 'TRAILING_BALANCE'`,
      [tradingAccountId],
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw new ChallengeRiskError(
        "DRAWDOWN_STATE_NOT_FOUND",
        "Trailing drawdown state is missing",
      );
    }
    return drawdownRecord(row);
  }

  claim(input: ClaimChallengeTerminalBreachInput): Promise<ClaimChallengeTerminalBreachResult> {
    validateClaim(input);
    return withTransaction(this.database.pool, async (transaction) => {
      return claimChallengeTerminalBreachInTransaction(transaction, {
        kind: "RISK_FLOOR",
        riskBreachId: input.riskBreachId,
        tradingAccountId: input.tradingAccountId,
        lifecycleVersion: input.lifecycleVersion,
        evaluation: input.evaluation,
        evidence: input.evidence,
        detectedAt: input.detectedAt,
      });
    });
  }

  finalize(proof: ChallengeLiquidationSettlementProof): Promise<ChallengeBreachFinalizationResult> {
    if (
      proof.kind !== "CHALLENGE_LIQUIDATION_SETTLEMENT_PROOF" ||
      proof.liquidationOperationId.trim().length === 0
    ) {
      throw new ChallengeRiskError(
        "CHALLENGE_BREACH_FINALIZATION_CONFLICT",
        "Internal liquidation settlement proof is invalid",
      );
    }
    decimalFromString(proof.finalBalance);
    decimalFromString(proof.finalEquity);

    return withTransaction(this.database.pool, async (transaction) => {
      const discovered = await transaction.query<BreachRow>(`${BREACH_SELECT} WHERE id=$1`, [
        proof.riskBreachId,
      ]);
      if (discovered.rows[0]?.trading_account_id !== proof.tradingAccountId)
        throw new ChallengeRiskError("CHALLENGE_BREACH_NOT_FOUND", "Risk breach was not found");
      const lifecycle = await lockChallengeLifecycle(transaction, proof.tradingAccountId);
      const breachResult = await transaction.query<BreachRow>(
        `${BREACH_SELECT} WHERE id = $1 FOR UPDATE`,
        [proof.riskBreachId],
      );
      const breach = breachResult.rows[0];
      if (breach === undefined || breach.trading_account_id !== proof.tradingAccountId) {
        throw new ChallengeRiskError("CHALLENGE_BREACH_NOT_FOUND", "Risk breach was not found");
      }
      if (lifecycle === undefined) {
        throw new ChallengeRiskError(
          "CHALLENGE_RISK_NOT_ELIGIBLE",
          "Challenge lifecycle is missing",
        );
      }
      if (breach.status === "FINALIZED") {
        return {
          breach: breachRecord(breach),
          challengeId: lifecycle.challenge_id,
          phaseId: lifecycle.phase_id,
          attemptId: lifecycle.attempt_id,
          finalized: false,
        };
      }
      if (
        !["CLAIMED", "PROCESSING"].includes(breach.status) ||
        lifecycle.account_status !== "BREACH_PROCESSING" ||
        lifecycle.attempt_status !== "ACTIVE" ||
        lifecycle.phase_status !== "ACTIVE" ||
        lifecycle.challenge_status !== "ACTIVE"
      ) {
        throw new ChallengeRiskError(
          "CHALLENGE_BREACH_FINALIZATION_CONFLICT",
          "Challenge breach lifecycle cannot be finalized from its current state",
        );
      }

      const failureReason = breach.rule_type;
      const exposure = await transaction.query(
        "SELECT 1 FROM positions WHERE trading_account_id=$1 AND status IN ('OPEN','CLOSING') UNION ALL SELECT 1 FROM orders WHERE trading_account_id=$1 AND status IN ('PENDING','ACCEPTED','TRIGGERED') LIMIT 1",
        [proof.tradingAccountId],
      );
      if (exposure.rowCount !== 0 || !sameMoney(proof.finalBalance, proof.finalEquity))
        throw new ChallengeRiskError(
          "CHALLENGE_BREACH_FINALIZATION_CONFLICT",
          "Liquidation must prove flat settled financial authority",
        );
      const balance = await transaction.query<{ balance: string }>(
        "SELECT balance::text FROM trading_accounts WHERE id=$1",
        [proof.tradingAccountId],
      );
      if (!sameMoney(balance.rows[0]!.balance, proof.finalBalance))
        await assertAccountDayWrite(transaction, proof.tradingAccountId, proof.finalizedAt);
      await setBalanceMutationSource(transaction, {
        tradingAccountId: proof.tradingAccountId,
        sourceType: "CHALLENGE_BREACH_FINALIZATION",
        sourceEventId: proof.riskBreachId,
      });
      const account = await transaction.query(
        `UPDATE trading_accounts
            SET status = 'FAILED', lock_reason = $2, balance = $3, equity_snapshot = $4,
                updated_at = $5, closed_at = $5, version = version + 1
          WHERE id = $1 AND status = 'BREACH_PROCESSING' AND version = $6`,
        [
          proof.tradingAccountId,
          failureReason,
          proof.finalBalance,
          proof.finalEquity,
          proof.finalizedAt,
          toBigInt(lifecycle.account_version).toString(),
        ],
      );
      // Hook B: terminates the lifecycle only when Hook A deferred; otherwise ALREADY_TERMINAL.
      await terminateLifecycleForRiskBreach(transaction, proof.tradingAccountId);
      const attempt = await transaction.query(
        `UPDATE challenge_phase_attempts
            SET status = 'FAILED', failed_at = $2, failure_reason = $3, version = version + 1
          WHERE id = $1 AND status = 'ACTIVE' AND version = $4`,
        [
          lifecycle.attempt_id,
          proof.finalizedAt,
          failureReason,
          toBigInt(lifecycle.attempt_version).toString(),
        ],
      );
      const phase = await transaction.query(
        `UPDATE challenge_phases SET status = 'FAILED'
          WHERE id = $1 AND status = 'ACTIVE'`,
        [lifecycle.phase_id],
      );
      const challenge = await transaction.query(
        `UPDATE challenges SET status = 'FAILED', failed_at = $2, version = version + 1
          WHERE id = $1 AND status = 'ACTIVE' AND version = $3`,
        [
          lifecycle.challenge_id,
          proof.finalizedAt,
          toBigInt(lifecycle.challenge_version).toString(),
        ],
      );
      const finalized = await transaction.query<BreachRow>(
        `UPDATE risk_breaches SET status = 'FINALIZED', finalized_at = $2
          WHERE id = $1 AND status IN ('CLAIMED', 'PROCESSING')
        RETURNING id, trading_account_id, lifecycle_version, breach_key, rule_type, status,
                  evidence, detected_at, finalized_at`,
        [proof.riskBreachId, proof.finalizedAt],
      );
      if (
        account.rowCount !== 1 ||
        attempt.rowCount !== 1 ||
        phase.rowCount !== 1 ||
        challenge.rowCount !== 1 ||
        finalized.rowCount !== 1
      ) {
        throw new ChallengeRiskError(
          "CHALLENGE_BREACH_FINALIZATION_CONFLICT",
          "Challenge lifecycle changed during breach finalization",
        );
      }
      await appendOutbox(transaction, {
        eventType: "ChallengeFailed",
        aggregateType: "Challenge",
        aggregateId: lifecycle.challenge_id,
        payload: {
          challengeId: lifecycle.challenge_id,
          phaseId: lifecycle.phase_id,
          attemptId: lifecycle.attempt_id,
          tradingAccountId: proof.tradingAccountId,
          riskBreachId: proof.riskBreachId,
          failureClassification: failureReason,
          failedAt: proof.finalizedAt.toISOString(),
        },
        occurredAt: proof.finalizedAt,
      });
      const finalizedRow = finalized.rows[0];
      if (finalizedRow === undefined) {
        throw new ChallengeRiskError("CHALLENGE_BREACH_NOT_FOUND", "Finalized breach is missing");
      }
      return {
        breach: breachRecord(finalizedRow),
        challengeId: lifecycle.challenge_id,
        phaseId: lifecycle.phase_id,
        attemptId: lifecycle.attempt_id,
        finalized: true,
      };
    });
  }

  async findRecoverable(): Promise<readonly RecoverableChallengeBreach[]> {
    const result = await this.database.query<RecoveryRow>(
      `SELECT rb.id, rb.trading_account_id, rb.lifecycle_version, rb.breach_key,
              rb.rule_type, rb.status, rb.evidence, rb.detected_at, rb.finalized_at,
              c.id AS challenge_id, c.status AS challenge_status, c.version AS challenge_version,
              p.id AS phase_id, p.status AS phase_status,
              a.id AS attempt_id, a.status AS attempt_status, a.version AS attempt_version,
              t.status AS account_status, t.version AS account_version, t.purpose
         FROM trading_accounts t
         JOIN challenge_phase_attempts a ON a.trading_account_id = t.id
         JOIN challenge_phases p ON p.id = a.challenge_phase_id
         JOIN challenges c ON c.id = p.challenge_id
         JOIN risk_breaches rb ON rb.trading_account_id = t.id
        WHERE t.purpose = 'CHALLENGE'
          AND t.status = 'BREACH_PROCESSING'
          AND rb.status IN ('CLAIMED', 'PROCESSING')
        ORDER BY rb.detected_at, rb.id`,
      [],
    );
    return result.rows.map((row) => ({
      breach: breachRecord(row),
      challengeId: row.challenge_id,
      phaseId: row.phase_id,
      attemptId: row.attempt_id,
      accountVersion: toBigInt(row.account_version),
    }));
  }
}
