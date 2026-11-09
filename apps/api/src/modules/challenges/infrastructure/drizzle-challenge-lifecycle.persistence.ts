import { randomUUID } from "node:crypto";
import type { JsonObject } from "@propfirm/contracts/api";
import type {
  ChallengeId,
  ChallengePhaseAttemptId,
  ChallengePhaseId,
  ChallengeReviewId,
  TradingAccountId,
} from "@propfirm/contracts/ids";
import {
  allocateDisplayNumber,
  assertAccountRiskSettled,
  assertNoPendingAccountRiskHold,
  completeAccountLifecycle,
  enforceLifecycleDeadlines,
  lockLifecycleAuthority,
  readSubscriptionCoverage,
  withTransaction,
  type LockedAccountLifecycle,
  type DatabaseClient,
  type DatabaseTransaction,
} from "@propfirm/database";
import { recordAdminAuditEvent } from "../../../platform/audit/index.js";
import {
  ADMIN_REJECTION_REASON,
  DEADLINE_EXPIRY_REASON,
  REVIEW_LOCK_REASON,
  assertResetEligible,
  assertReviewable,
  challengeError,
  buildChallengeEligibilitySnapshot,
  completionRequiredProfit,
  completionConsistencyPct,
  evaluateChallengeCompletion,
  phaseCount,
  completionSettlementAt,
  type AttemptStatus,
  type ChallengeType,
} from "../domain/index.js";
import type {
  ApplyResetPersistenceInput,
  ChallengeActivationTransaction,
  ChallengeCreationTransaction,
  ChallengeLifecyclePersistencePort,
  ChallengeCompletionReviewPersistencePort,
  ChallengeLifecycleResult,
  ChallengeReviewResult,
  CreateChallengePersistenceInput,
  ExpireAttemptPersistenceInput,
  RequestPhaseReviewPersistenceInput,
  RequestCompletionReviewPersistenceInput,
  CompletionReviewRequestResult,
  ReviewDecisionExpectation,
  SubmitReviewPersistenceInput,
  TransactionBoundChallengeCreationPersistencePort,
} from "../application/index.js";
import { requestMappedCompletionReview } from "./evaluation-qualification-persistence.js";
import { advanceEvaluationPhase } from "./evaluation-phase-advance.js";

export interface LifecycleRow extends Record<string, unknown> {
  readonly challenge_id: string;
  readonly phase_id: string;
  readonly attempt_id: string;
  readonly trading_account_id: string;
  readonly challenge_status: string;
  readonly phase_status: string;
  readonly attempt_status: string;
  readonly trading_account_status: string;
  readonly challenge_type: ChallengeType;
  readonly original_account_size: string;
  readonly rule_snapshot: JsonObject;
  readonly rule_snapshot_version: number;
  readonly phase_number: number;
  readonly attempt_number: number;
  readonly base_public_number: string | bigint;
  readonly public_account_id: string;
  readonly started_at: Date | null;
  readonly deadline_at: Date | null;
  readonly challenge_version: string | bigint;
  readonly attempt_version: string | bigint;
  readonly account_version: string | bigint;
}

interface ReviewRequestRow extends Record<string, unknown> {
  readonly eligibility_snapshot: JsonObject;
}

interface CompletionEvidenceRow extends Record<string, unknown> {
  readonly starting_balance: string;
  readonly settled_balance: string;
  readonly equity: string;
  readonly profit_target_pct: string;
  readonly total_net_profit: string;
  readonly highest_profitable_day: string;
  readonly consistency_pct: string | null;
  readonly profit_version: string | bigint;
  readonly scalping_realized_net_profit: string;
  readonly scalping_pct: string | null;
  readonly completion_hold: boolean;
  readonly consistency_limit_percent: string | null;
  readonly minimum_trading_days: number;
  readonly required_profitable_days: number;
  readonly required_green_days: number;
  readonly qualifying_day_percent: string | null;
  readonly required_profitable_weeks: number;
  readonly journey_minimum_trading_days: number;
  readonly special_rule_type: "NONE" | "PRECISION_SCORE" | "AXIS_IDEA_RISK";
  readonly purchased_rule_version_id: string | null;
  readonly purchased_rule_version: number | null;
  readonly purchased_duration_days: number | null;
  readonly model_rule_version_id: string | null;
  readonly trading_days: number;
  readonly profitable_days: number;
  readonly qualifying_days: number;
  readonly profitable_weeks: number;
  readonly journey_trading_days: number;
  readonly average_planned_risk_percent: string | null;
  readonly all_ideas_have_valid_stop_loss: boolean;
  readonly worst_day_percent: string | null;
  readonly precision_average_planned_risk_percent: string | null;
  readonly precision_max_best_day_percent: string | null;
  readonly precision_max_single_day_loss_percent: string | null;
  readonly scalping_version: string | bigint;
  readonly broker_trading_day: string | null;
  readonly daily_reference: string | null;
  readonly daily_floor: string | null;
  readonly highest_balance: string | null;
  readonly trailing_floor: string | null;
  readonly drawdown_version: string | bigint | null;
  readonly news_warning_count: string;
  readonly news_violation_count: string;
  readonly terminal_breach_count: string;
  readonly open_position_count: string;
  readonly pending_order_count: string;
}

interface RealizationRow extends Record<string, unknown> {
  readonly net_realized_pnl: string;
  readonly executed_at: Date;
}

interface IdempotencyRow extends Record<string, unknown> {
  readonly request_fingerprint: string;
  readonly status: string;
  readonly result_reference_id: string | null;
  readonly response_snapshot: JsonObject | null;
}

interface ReviewReplayRow extends Record<string, unknown> {
  readonly decision: "APPROVE" | "HOLD" | "REJECT";
  readonly challenge_phase_attempt_id: string;
}

interface ExistingChallengeRow extends Record<string, unknown> {
  readonly id: string;
}

interface OrderAuthorityRow extends Record<string, unknown> {
  readonly status: string;
  readonly user_id: string;
}

const activationTransactions = new WeakMap<ChallengeActivationTransaction, DatabaseTransaction>();
const creationTransactions = new WeakMap<ChallengeCreationTransaction, DatabaseTransaction>();

function activationContext(transaction: DatabaseTransaction): ChallengeActivationTransaction {
  const context = Object.freeze({ kind: "CHALLENGE_ACTIVATION_TRANSACTION" as const });
  activationTransactions.set(context, transaction);
  return context;
}

export function challengeCreationTransactionForDatabaseTransaction(
  transaction: DatabaseTransaction,
): ChallengeCreationTransaction {
  const context = Object.freeze({ kind: "CHALLENGE_CREATION_TRANSACTION" as const });
  creationTransactions.set(context, transaction);
  return context;
}

export function databaseTransactionForChallengeCreation(
  context: ChallengeCreationTransaction,
): DatabaseTransaction {
  const transaction = creationTransactions.get(context);
  if (transaction === undefined) {
    throw challengeError("STATE_CONFLICT", "Invalid Challenge creation transaction capability");
  }
  return transaction;
}

/** Infrastructure bridge for a future Day-15 transaction-bound risk bootstrap adapter. */
export function databaseTransactionForChallengeActivation(
  context: ChallengeActivationTransaction,
): DatabaseTransaction {
  const transaction = activationTransactions.get(context);
  if (transaction === undefined) {
    throw challengeError("STATE_CONFLICT", "Invalid Challenge activation transaction capability");
  }
  return transaction;
}

export function toBigInt(value: string | bigint): bigint {
  return typeof value === "bigint" ? value : BigInt(value);
}

/** `YYYY-MM-DD` of an instant in UTC (D-02: all risk days are UTC days). */
export function utcDayOf(instant: Date): string {
  return instant.toISOString().slice(0, 10);
}

export function lifecycleResult(row: LifecycleRow): ChallengeLifecycleResult {
  return {
    challengeId: row.challenge_id as ChallengeId,
    phaseId: row.phase_id as ChallengePhaseId,
    attemptId: row.attempt_id as ChallengePhaseAttemptId,
    tradingAccountId: row.trading_account_id as TradingAccountId,
    challengeStatus: row.challenge_status,
    phaseStatus: row.phase_status,
    attemptStatus: row.attempt_status,
    tradingAccountStatus: row.trading_account_status,
    challengeType: row.challenge_type,
    accountSize: row.original_account_size,
    ruleSnapshot: row.rule_snapshot,
    ruleSnapshotVersion: row.rule_snapshot_version,
    phaseNumber: row.phase_number,
    attemptNumber: row.attempt_number,
    basePublicNumber: toBigInt(row.base_public_number),
    publicAccountId: row.public_account_id,
    startedAt: row.started_at,
    deadlineAt: row.deadline_at,
  };
}

export function versions(row: LifecycleRow) {
  return {
    challenge: toBigInt(row.challenge_version),
    attempt: toBigInt(row.attempt_version),
    account: toBigInt(row.account_version),
  };
}

const LIFECYCLE_SELECT = `
SELECT c.id AS challenge_id,
       p.id AS phase_id,
       a.id AS attempt_id,
       t.id AS trading_account_id,
       c.status AS challenge_status,
       p.status AS phase_status,
       a.status AS attempt_status,
       t.status AS trading_account_status,
       c.challenge_type,
       c.original_account_size,
       p.rule_snapshot,
       t.rule_snapshot_version,
       p.phase_number,
       a.attempt_number,
       a.base_public_number,
       a.public_account_id,
       a.started_at,
       a.deadline_at,
       c.version AS challenge_version,
       a.version AS attempt_version,
       t.version AS account_version
  FROM challenge_phase_attempts a
  JOIN challenge_phases p ON p.id = a.challenge_phase_id
  JOIN challenges c ON c.id = p.challenge_id
  JOIN trading_accounts t ON t.id = a.trading_account_id`;

export async function loadLifecycle(
  transaction: DatabaseTransaction,
  attemptId: string,
  lock: boolean,
): Promise<LifecycleRow> {
  // Order entry and settlement serialize on the account. Use the same first lock
  // for completion, expiry, and Admin review to avoid inverse lifecycle lock order.
  if (lock) {
    await transaction.query(
      `SELECT t.id FROM challenge_phase_attempts a
         JOIN trading_accounts t ON t.id=a.trading_account_id
        WHERE a.id=$1 FOR UPDATE OF t`,
      [attemptId],
    );
  }
  const discovery = await transaction.query<LifecycleRow>(`${LIFECYCLE_SELECT} WHERE a.id=$1`, [
    attemptId,
  ]);
  const relation = discovery.rows[0];
  if (lock && relation !== undefined) {
    await transaction.query("SELECT id FROM challenges WHERE id=$1 FOR UPDATE", [
      relation.challenge_id,
    ]);
    await transaction.query("SELECT id FROM challenge_phases WHERE id=$1 FOR UPDATE", [
      relation.phase_id,
    ]);
    await transaction.query("SELECT id FROM challenge_phase_attempts WHERE id=$1 FOR UPDATE", [
      attemptId,
    ]);
  }
  const result = await transaction.query<LifecycleRow>(`${LIFECYCLE_SELECT} WHERE a.id = $1`, [
    attemptId,
  ]);
  const row = result.rows[0];
  if (
    lock &&
    relation !== undefined &&
    (row?.challenge_id !== relation.challenge_id ||
      row.phase_id !== relation.phase_id ||
      row.trading_account_id !== relation.trading_account_id)
  )
    throw new Error("CHALLENGE_LIFECYCLE_RELATIONSHIP_CONFLICT");
  if (row === undefined) {
    throw challengeError("CHALLENGE_NOT_FOUND", "Challenge attempt was not found");
  }
  return row;
}

async function loadCurrentLifecycleForChallenge(
  transaction: DatabaseTransaction,
  challengeId: string,
): Promise<LifecycleRow> {
  const result = await transaction.query<LifecycleRow>(
    `${LIFECYCLE_SELECT}
      WHERE c.id = $1 AND p.phase_number = c.current_phase_number
      ORDER BY a.attempt_number DESC
      LIMIT 1`,
    [challengeId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw challengeError("CHALLENGE_NOT_FOUND", "Challenge lifecycle is incomplete");
  }
  return row;
}

export async function appendOutbox(
  transaction: DatabaseTransaction,
  eventType: string,
  challengeId: string,
  payload: JsonObject,
  occurredAt: Date,
): Promise<void> {
  await transaction.query(
    `INSERT INTO outbox_messages
       (id, event_type, aggregate_type, aggregate_id, payload, created_at, available_at,
        published_at, attempt_count)
     VALUES ($1, $2, 'Challenge', $3, $4::jsonb, $5, $5, NULL, 0)`,
    [randomUUID(), eventType, challengeId, JSON.stringify(payload), occurredAt],
  );
}

export async function insertPendingAttemptState(
  transaction: DatabaseTransaction,
  input: {
    readonly userId: string;
    readonly challengeId: string;
    readonly phaseId: string;
    readonly attemptId: string;
    readonly tradingAccountId: string;
    readonly phaseNumber: number;
    readonly attemptNumber: number;
    readonly accountSize: string;
    readonly profitTargetPct: string;
    readonly ruleSnapshot: JsonObject;
    readonly ruleSnapshotVersion: number;
    readonly basePublicNumber: bigint;
    readonly publicAccountId: string;
    readonly createdAt: Date;
    readonly startedAt: Date | null;
    readonly deadlineAt: Date | null;
  },
): Promise<void> {
  await transaction.query(
    `INSERT INTO challenge_phases
       (id, challenge_id, phase_number, rule_snapshot, profit_target_pct, status, created_at)
     VALUES ($1, $2, $3, $4::jsonb, $5, 'PENDING', $6)`,
    [
      input.phaseId,
      input.challengeId,
      input.phaseNumber,
      JSON.stringify(input.ruleSnapshot),
      input.profitTargetPct,
      input.createdAt,
    ],
  );
  await transaction.query(
    `INSERT INTO trading_accounts
       (id, user_id, public_account_id, purpose, currency, starting_balance, balance,
        equity_snapshot, floating_pnl_snapshot, realized_pnl_snapshot, used_margin_snapshot,
        status, lock_reason, rule_snapshot, rule_snapshot_version, created_at, updated_at, version)
     VALUES ($1, $2, $3, 'CHALLENGE', 'USD', $4, $4, $4, 0, 0, 0,
             'PENDING', NULL, $5::jsonb, $6, $7, $7, 0)`,
    [
      input.tradingAccountId,
      input.userId,
      input.publicAccountId,
      input.accountSize,
      JSON.stringify(input.ruleSnapshot),
      input.ruleSnapshotVersion,
      input.createdAt,
    ],
  );
  await transaction.query(
    `INSERT INTO challenge_phase_attempts
       (id, challenge_phase_id, attempt_number, trading_account_id, public_account_id,
        base_public_number, started_at, deadline_at, status, created_at, version)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'PENDING', $9, 0)`,
    [
      input.attemptId,
      input.phaseId,
      input.attemptNumber,
      input.tradingAccountId,
      input.publicAccountId,
      input.basePublicNumber.toString(),
      input.startedAt,
      input.deadlineAt,
      input.createdAt,
    ],
  );
  await transaction.query(
    `INSERT INTO challenge_profit_aggregates
       (challenge_phase_attempt_id, total_net_profit, highest_profitable_day,
        consistency_pct, updated_at, version)
     VALUES ($1, 0, 0, NULL, $2, 0)`,
    [input.attemptId, input.createdAt],
  );
  await transaction.query(
    `INSERT INTO challenge_scalping_aggregates
       (challenge_phase_attempt_id, scalping_realized_net_profit, total_net_profit,
        scalping_pct, completion_hold, updated_at, version)
     VALUES ($1, 0, 0, NULL, false, $2, 0)`,
    [input.attemptId, input.createdAt],
  );
}

export async function activatePendingAttempt(
  transaction: DatabaseTransaction,
  input: {
    readonly phaseId: string;
    readonly attemptId: string;
    readonly tradingAccountId: string;
    readonly activatedAt: Date;
    readonly activatePhase?: boolean;
  },
): Promise<void> {
  const account = await transaction.query(
    `UPDATE trading_accounts
        SET status = 'ACTIVE', activated_at = $2, updated_at = $2, version = version + 1
      WHERE id = $1 AND status = 'PENDING' AND version = 0`,
    [input.tradingAccountId, input.activatedAt],
  );
  const attempt = await transaction.query(
    `UPDATE challenge_phase_attempts
        SET status = 'ACTIVE', version = version + 1
      WHERE id = $1 AND status = 'PENDING' AND version = 0`,
    [input.attemptId],
  );
  const phase =
    input.activatePhase === false
      ? null
      : await transaction.query(
          `UPDATE challenge_phases SET status = 'ACTIVE' WHERE id = $1 AND status = 'PENDING'`,
          [input.phaseId],
        );
  if (
    account.rowCount !== 1 ||
    attempt.rowCount !== 1 ||
    (phase !== null && phase.rowCount !== 1)
  ) {
    throw challengeError("RESOURCE_VERSION_CONFLICT", "Challenge activation state changed");
  }
}

export function jsonDate(date: Date): string {
  return date.toISOString();
}

function isUniqueViolation(error: unknown): error is { code: "23505" } {
  return typeof error === "object" && error !== null && "code" in error && error.code === "23505";
}

export async function transitionToPendingAdminReview(
  transaction: DatabaseTransaction,
  row: LifecycleRow,
  eligibilitySnapshot: JsonObject,
  requestedAt: Date,
): Promise<ChallengeLifecycleResult> {
  await transaction.query(
    `INSERT INTO challenge_review_requests
       (challenge_phase_attempt_id, eligibility_snapshot, requested_at)
     VALUES ($1, $2::jsonb, $3)`,
    [row.attempt_id, JSON.stringify(eligibilitySnapshot), requestedAt],
  );
  const currentVersions = versions(row);
  const attempt = await transaction.query(
    `UPDATE challenge_phase_attempts
        SET status = 'PENDING_ADMIN_REVIEW', version = version + 1
      WHERE id = $1 AND status = 'ACTIVE' AND version = $2`,
    [row.attempt_id, currentVersions.attempt.toString()],
  );
  const phase = await transaction.query(
    `UPDATE challenge_phases SET status = 'PENDING_ADMIN_REVIEW'
      WHERE id = $1 AND status = 'ACTIVE'`,
    [row.phase_id],
  );
  const challenge = await transaction.query(
    `UPDATE challenges SET status = 'PENDING_ADMIN_REVIEW', version = version + 1
      WHERE id = $1 AND status = 'ACTIVE' AND version = $2`,
    [row.challenge_id, currentVersions.challenge.toString()],
  );
  const account = await transaction.query(
    `UPDATE trading_accounts
        SET status = 'LOCKED', lock_reason = $2, updated_at = $3, version = version + 1
      WHERE id = $1 AND status = 'ACTIVE' AND version = $4`,
    [row.trading_account_id, REVIEW_LOCK_REASON, requestedAt, currentVersions.account.toString()],
  );
  if (
    attempt.rowCount !== 1 ||
    phase.rowCount !== 1 ||
    challenge.rowCount !== 1 ||
    account.rowCount !== 1
  ) {
    throw challengeError("RESOURCE_VERSION_CONFLICT", "Review request state changed");
  }
  await appendOutbox(
    transaction,
    "ChallengePhaseReviewRequested",
    row.challenge_id,
    {
      challengeId: row.challenge_id,
      phaseId: row.phase_id,
      attemptId: row.attempt_id,
      tradingAccountId: row.trading_account_id,
      phaseNumber: row.phase_number,
      attemptNumber: row.attempt_number,
      requestedAt: jsonDate(requestedAt),
    },
    requestedAt,
  );
  return lifecycleResult(await loadLifecycle(transaction, row.attempt_id, false));
}

/** Mapped (rolling) accounts only: the lifecycle authority, taken before challenge rows. */
async function lockMappedLifecycle(
  transaction: DatabaseTransaction,
  attemptId: string,
): Promise<LockedAccountLifecycle | null> {
  const discovered = await transaction.query<
    { trading_account_id: string } & Record<string, unknown>
  >(
    `SELECT a.trading_account_id FROM challenge_phase_attempts a
       JOIN account_lifecycle_accounts m ON m.trading_account_id = a.trading_account_id
      WHERE a.id = $1`,
    [attemptId],
  );
  const accountId = discovered.rows[0]?.trading_account_id;
  if (accountId === undefined) return null;
  const authority = await lockLifecycleAuthority(
    transaction,
    { by: "account", tradingAccountId: accountId },
    { subscription: true },
  );
  if (authority === null)
    throw challengeError("STATE_CONFLICT", "Account lifecycle authority is unavailable");
  return authority.lifecycle;
}

/** The reviewed lifecycle version must still be current; legacy attempts carry none. */
function assertExpectedLifecycleVersion(
  lifecycle: LockedAccountLifecycle | null,
  expected: ReviewDecisionExpectation,
): void {
  if (lifecycle === null) {
    if (expected.lifecycleVersion !== undefined)
      throw challengeError("STATE_CONFLICT", "A legacy attempt has no lifecycle version to fence");
    return;
  }
  if (expected.lifecycleVersion === undefined)
    throw challengeError(
      "STATE_CONFLICT",
      "A lifecycle-mapped attempt needs the expected lifecycle version",
    );
  if (lifecycle.version.toString() !== expected.lifecycleVersion)
    throw challengeError("STATE_CONFLICT", "Lifecycle version changed; refresh and review again");
}

/** Attempt version and exact phase fence: a phase-1 decision can never advance phase 2. */
function assertExpectedAttempt(row: LifecycleRow, expected: ReviewDecisionExpectation): void {
  if (row.phase_number !== expected.phaseNumber)
    throw challengeError("STATE_CONFLICT", "The reviewed phase does not match this attempt");
  if (row.attempt_version.toString() !== expected.attemptVersion)
    throw challengeError("STATE_CONFLICT", "Attempt version changed; refresh and review again");
}

async function assertQualificationReconciled(
  transaction: DatabaseTransaction,
  attemptId: string,
): Promise<void> {
  const latest = await transaction.query<{ status: string } & Record<string, unknown>>(
    `SELECT r.status FROM evaluation_qualifications q
       JOIN evaluation_qualification_reconciliations r ON r.qualification_id = q.id
      WHERE q.challenge_phase_attempt_id = $1 ORDER BY r.sequence DESC LIMIT 1`,
    [attemptId],
  );
  if (latest.rows[0]?.status !== "RECONCILED")
    throw challengeError(
      "STATE_CONFLICT",
      "A rolling evaluation is approved only after its qualification is reconciled",
    );
}

export class DrizzleChallengeLifecyclePersistence
  implements
    ChallengeLifecyclePersistencePort,
    ChallengeCompletionReviewPersistencePort,
    TransactionBoundChallengeCreationPersistencePort
{
  constructor(private readonly database: DatabaseClient) {}

  async createChallenge(input: CreateChallengePersistenceInput): Promise<ChallengeLifecycleResult> {
    try {
      return await withTransaction(this.database.pool, (transaction) =>
        this.createChallengeWithTransaction(transaction, input),
      );
    } catch (error: unknown) {
      if (!isUniqueViolation(error)) throw error;
      return withTransaction(this.database.pool, async (transaction) => {
        const existing = await transaction.query<ExistingChallengeRow>(
          input.orderItemId === undefined
            ? "SELECT id FROM challenges WHERE challenge_order_id = $1 AND challenge_order_item_id IS NULL"
            : "SELECT id FROM challenges WHERE challenge_order_item_id = $1",
          [input.orderItemId ?? input.orderId],
        );
        const challenge = existing.rows[0];
        if (challenge === undefined) throw error;
        return lifecycleResult(await loadCurrentLifecycleForChallenge(transaction, challenge.id));
      });
    }
  }

  createChallengeInTransaction(
    context: ChallengeCreationTransaction,
    input: CreateChallengePersistenceInput,
  ): Promise<ChallengeLifecycleResult> {
    return this.createChallengeWithTransaction(
      databaseTransactionForChallengeCreation(context),
      input,
    );
  }

  private async createChallengeWithTransaction(
    transaction: DatabaseTransaction,
    input: CreateChallengePersistenceInput,
  ): Promise<ChallengeLifecycleResult> {
    const existing = await transaction.query<ExistingChallengeRow>(
      input.orderItemId === undefined
        ? "SELECT id FROM challenges WHERE challenge_order_id = $1 AND challenge_order_item_id IS NULL"
        : "SELECT id FROM challenges WHERE challenge_order_item_id = $1",
      [input.orderItemId ?? input.orderId],
    );
    const existingChallenge = existing.rows[0];
    if (existingChallenge !== undefined) {
      return lifecycleResult(
        await loadCurrentLifecycleForChallenge(transaction, existingChallenge.id),
      );
    }

    const authority = await transaction.query<OrderAuthorityRow>(
      "SELECT status, user_id FROM challenge_orders WHERE id = $1 FOR UPDATE",
      [input.orderId],
    );
    const order = authority.rows[0];
    if (order === undefined) {
      throw challengeError("CHALLENGE_NOT_FOUND", "ChallengeOrder was not found");
    }
    if (order.status !== "COMPLETED") {
      throw challengeError(
        "CHALLENGE_ORDER_NOT_COMPLETED",
        "Challenge creation requires a COMPLETED ChallengeOrder",
      );
    }
    if (order.user_id !== input.userId) {
      throw challengeError("STATE_CONFLICT", "ChallengeOrder user does not match Challenge owner");
    }
    if (input.orderItemId !== undefined) {
      const item = await transaction.query<{ id: string } & Record<string, unknown>>(
        "SELECT id FROM challenge_order_items WHERE id=$1 AND order_id=$2 FOR UPDATE",
        [input.orderItemId, input.orderId],
      );
      if (item.rows[0] === undefined) {
        throw challengeError("STATE_CONFLICT", "ChallengeOrderItem does not belong to the order");
      }
    }

    const basePublicNumber = await allocateDisplayNumber(transaction, input.displayNumberNamespace);
    const publicAccountId = input.publicIdForBaseNumber(basePublicNumber);
    await transaction.query(
      `INSERT INTO challenges
             (id, user_id, challenge_order_id, challenge_order_item_id, challenge_type, challenge_model_id,
              model_rule_version_id, original_account_size, product_version,
              current_phase_number, status, created_at, version)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 1, 'PENDING_ACTIVATION', $10, 0)`,
      [
        input.challengeId,
        input.userId,
        input.orderId,
        input.orderItemId ?? null,
        input.challengeType,
        input.challengeModelId ?? null,
        input.modelRuleVersionId ?? null,
        input.accountSize,
        input.productVersion,
        input.createdAt,
      ],
    );
    await insertPendingAttemptState(transaction, {
      userId: input.userId,
      challengeId: input.challengeId,
      phaseId: input.phaseId,
      attemptId: input.attemptId,
      tradingAccountId: input.tradingAccountId,
      phaseNumber: 1,
      attemptNumber: 1,
      accountSize: input.accountSize,
      profitTargetPct: input.profitTargetPct,
      ruleSnapshot: input.ruleSnapshot,
      ruleSnapshotVersion: input.ruleSnapshotVersion,
      basePublicNumber,
      publicAccountId,
      createdAt: input.createdAt,
      startedAt: null,
      deadlineAt: input.deadlineAt,
    });

    const pending = lifecycleResult(await loadLifecycle(transaction, input.attemptId, false));
    await input.bootstrap(activationContext(transaction), pending);
    await activatePendingAttempt(transaction, {
      phaseId: input.phaseId,
      attemptId: input.attemptId,
      tradingAccountId: input.tradingAccountId,
      activatedAt: input.createdAt,
    });
    const challenge = await transaction.query(
      `UPDATE challenges
              SET status = 'ACTIVE', version = version + 1
            WHERE id = $1 AND status = 'PENDING_ACTIVATION' AND version = 0`,
      [input.challengeId],
    );
    if (challenge.rowCount !== 1) {
      throw challengeError("RESOURCE_VERSION_CONFLICT", "Challenge activation state changed");
    }

    await appendOutbox(
      transaction,
      "ChallengeCreated",
      input.challengeId,
      {
        challengeId: input.challengeId,
        orderId: input.orderId,
        createdAt: jsonDate(input.createdAt),
      },
      input.createdAt,
    );
    await appendOutbox(
      transaction,
      "ChallengePhaseActivated",
      input.challengeId,
      {
        challengeId: input.challengeId,
        phaseId: input.phaseId,
        attemptId: input.attemptId,
        tradingAccountId: input.tradingAccountId,
        phaseNumber: 1,
        attemptNumber: 1,
        activatedAt: jsonDate(input.createdAt),
      },
      input.createdAt,
    );
    return lifecycleResult(await loadLifecycle(transaction, input.attemptId, false));
  }

  requestPhaseReview(input: RequestPhaseReviewPersistenceInput): Promise<ChallengeLifecycleResult> {
    return withTransaction(this.database.pool, async (transaction) => {
      const row = await loadLifecycle(transaction, input.attemptId, true);
      // Qualification needs a settled historical risk outcome, under the account lock (C3).
      await assertAccountRiskSettled(transaction, row.trading_account_id);
      const current = lifecycleResult(row);
      const existing = await transaction.query<ReviewRequestRow>(
        `SELECT eligibility_snapshot
           FROM challenge_review_requests
          WHERE challenge_phase_attempt_id = $1`,
        [input.attemptId],
      );
      if (existing.rows[0] !== undefined) {
        return current;
      }
      if (row.attempt_status !== "ACTIVE") {
        throw challengeError(
          "CHALLENGE_ATTEMPT_NOT_ACTIVE",
          "Only an ACTIVE attempt may request review",
        );
      }
      return transitionToPendingAdminReview(
        transaction,
        row,
        input.eligibilitySnapshot,
        input.requestedAt,
      );
    });
  }

  requestCompletionReview(
    input: RequestCompletionReviewPersistenceInput,
  ): Promise<CompletionReviewRequestResult> {
    return withTransaction(this.database.pool, async (transaction) => {
      // Lifecycle-mapped accounts run the T08/T09 state machine (design 5.2); every other account
      // continues into the legacy body below, unchanged.
      const mapped = await requestMappedCompletionReview(transaction, input);
      if (mapped !== null) return mapped;
      const row = await loadLifecycle(transaction, input.attemptId, true);
      await assertAccountRiskSettled(transaction, row.trading_account_id);
      const existing = await transaction.query<ReviewRequestRow>(
        `SELECT eligibility_snapshot FROM challenge_review_requests
          WHERE challenge_phase_attempt_id = $1`,
        [input.attemptId],
      );
      const replay = existing.rows[0];
      if (replay !== undefined) {
        return {
          type: "REPLAYED",
          lifecycle: lifecycleResult(row),
          eligibilitySnapshot: replay.eligibility_snapshot,
        };
      }

      const evidenceResult = await transaction.query<CompletionEvidenceRow>(
        `SELECT t.starting_balance, t.balance AS settled_balance, t.equity_snapshot AS equity,
                p.profit_target_pct, pa.total_net_profit, pa.highest_profitable_day,
                pa.consistency_pct, pa.version AS profit_version,
                sa.scalping_realized_net_profit, sa.scalping_pct, sa.completion_hold,
                sa.version AS scalping_version,
                CASE WHEN c.model_rule_version_id IS NULL THEN NULLIF(p.rule_snapshot->>'consistencyPercent','')
                     ELSE rv.consistency_percent::text END AS consistency_limit_percent,
                COALESCE(pr.minimum_trading_days,0) AS minimum_trading_days,
                COALESCE(pr.required_profitable_days,0) AS required_profitable_days,
                COALESCE(pr.required_green_days,0) AS required_green_days,
                pr.qualifying_day_percent::text,
                COALESCE(pr.required_profitable_weeks,0) AS required_profitable_weeks,
                COALESCE(rv.journey_minimum_trading_days,0) AS journey_minimum_trading_days,
                COALESCE(rv.special_rule_type,'NONE') AS special_rule_type,
                rv.id AS purchased_rule_version_id,
                rv.rule_version AS purchased_rule_version,rv.duration_days AS purchased_duration_days,
                c.model_rule_version_id,
                rv.precision_average_planned_risk_percent::text,
                rv.precision_max_best_day_percent::text,
                rv.precision_max_single_day_loss_percent::text,
                (SELECT COUNT(*)::int FROM challenge_daily_profit dp
                  WHERE dp.challenge_phase_attempt_id=a.id) AS trading_days,
                (SELECT COUNT(*)::int FROM challenge_daily_profit dp
                  WHERE dp.challenge_phase_attempt_id=a.id AND dp.realized_net_pnl>0) AS profitable_days,
                (SELECT COUNT(*)::int FROM challenge_daily_profit dp
                  WHERE dp.challenge_phase_attempt_id=a.id
                    AND pr.qualifying_day_percent IS NOT NULL
                    AND dp.realized_net_pnl >= t.starting_balance*pr.qualifying_day_percent/100) AS qualifying_days,
                (SELECT COUNT(*)::int FROM (
                   SELECT date_trunc('week',dp.broker_trading_day::timestamp)
                     FROM challenge_daily_profit dp
                    WHERE dp.challenge_phase_attempt_id=a.id
                    GROUP BY date_trunc('week',dp.broker_trading_day::timestamp)
                   HAVING pr.qualifying_week_percent IS NOT NULL
                      AND SUM(dp.realized_net_pnl)>=t.starting_balance*pr.qualifying_week_percent/100
                 ) weeks) AS profitable_weeks,
                (SELECT COUNT(DISTINCT jdp.broker_trading_day)::int
                   FROM challenge_phases jp
                   JOIN challenge_phase_attempts ja ON ja.challenge_phase_id=jp.id
                   JOIN challenge_daily_profit jdp ON jdp.challenge_phase_attempt_id=ja.id
                  WHERE jp.challenge_id=p.challenge_id) AS journey_trading_days,
                (SELECT AVG(idea.planned_risk_percent)::text FROM challenge_trading_ideas idea
                  WHERE idea.challenge_phase_attempt_id=a.id) AS average_planned_risk_percent,
                COALESCE((SELECT BOOL_AND(idea.valid_stop_loss) FROM challenge_trading_ideas idea
                  WHERE idea.challenge_phase_attempt_id=a.id),false) AS all_ideas_have_valid_stop_loss,
                (SELECT (MIN(dp.realized_net_pnl)/t.starting_balance*100)::text
                   FROM challenge_daily_profit dp
                  WHERE dp.challenge_phase_attempt_id=a.id) AS worst_day_percent,
                dr.broker_trading_day::text AS broker_trading_day,
                dr.daily_reference, dr.daily_floor,
                dd.highest_balance, dd.current_floor AS trailing_floor,
                dd.version AS drawdown_version,
                (SELECT COUNT(*)::text FROM risk_warnings rw
                  WHERE rw.trading_account_id = t.id
                    AND rw.warning_type = 'NEWS_RESTRICTION_WARNING') AS news_warning_count,
                (SELECT COUNT(*)::text FROM news_rule_events ne
                  WHERE ne.trading_account_id = t.id) AS news_violation_count,
                (SELECT COUNT(*)::text FROM risk_breaches rb
                  WHERE rb.trading_account_id = t.id
                    AND rb.status IN ('CLAIMED', 'PROCESSING', 'FINALIZED')) AS terminal_breach_count,
                (SELECT COUNT(*)::text FROM positions pos
                  WHERE pos.trading_account_id = t.id AND pos.status <> 'CLOSED') AS open_position_count,
                (SELECT COUNT(*)::text FROM orders o
                  WHERE o.trading_account_id = t.id AND o.status IN ('PENDING','ACCEPTED','TRIGGERED')) AS pending_order_count
           FROM challenge_phase_attempts a
           JOIN challenge_phases p ON p.id = a.challenge_phase_id
           JOIN challenges c ON c.id=p.challenge_id
           JOIN trading_accounts t ON t.id = a.trading_account_id
           LEFT JOIN challenge_model_rule_versions rv
             ON rv.id=c.model_rule_version_id AND rv.model_id=c.challenge_model_id
           LEFT JOIN challenge_model_phase_rules pr ON pr.rule_version_id=rv.id AND pr.phase_number=p.phase_number
           JOIN challenge_profit_aggregates pa ON pa.challenge_phase_attempt_id = a.id
           JOIN challenge_scalping_aggregates sa ON sa.challenge_phase_attempt_id = a.id
           LEFT JOIN LATERAL (
             SELECT broker_trading_day, daily_reference, daily_floor
               FROM daily_risk_states
              WHERE trading_account_id = t.id
              ORDER BY broker_trading_day DESC LIMIT 1
           ) dr ON true
           LEFT JOIN drawdown_states dd
             ON dd.trading_account_id = t.id AND dd.drawdown_type = 'TRAILING_BALANCE'
          WHERE a.id = $1`,
        [input.attemptId],
      );
      const evidence = evidenceResult.rows[0];
      if (evidence === undefined) {
        throw challengeError("STATE_CONFLICT", "Challenge completion projections are incomplete");
      }

      const realizations = await transaction.query<RealizationRow>(
        `SELECT net_realized_pnl, executed_at
           FROM trade_executions
          WHERE trading_account_id = $1
            AND execution_type IN ('CLOSE', 'PARTIAL_CLOSE', 'SL', 'TP')
            AND net_realized_pnl IS NOT NULL
          ORDER BY executed_at, id`,
        [row.trading_account_id],
      );
      const requiredProfit = completionRequiredProfit(
        evidence.starting_balance,
        evidence.profit_target_pct,
      );
      const qualifiedAt = completionSettlementAt(
        realizations.rows.map((realization) => ({
          netRealizedPnl: realization.net_realized_pnl,
          executedAt: realization.executed_at,
        })),
        requiredProfit,
      );
      const terminalBreachExists = BigInt(evidence.terminal_breach_count) > 0n;
      const consistencyPct =
        evidence.consistency_pct === null
          ? null
          : completionConsistencyPct(evidence.highest_profitable_day, evidence.total_net_profit);
      if (evidence.model_rule_version_id !== null && evidence.purchased_rule_version_id === null) {
        throw challengeError("STATE_CONFLICT", "Purchased challenge rule is unavailable");
      }
      // D-04 / D-61 breach wins: the floors come from durable state for the CURRENT UTC day, never
      // recomputed here. A latest daily row from another day (boundary capture pending, held day)
      // means the floors are unknown, so qualification is deferred, never granted.
      const riskFloors =
        evidence.broker_trading_day === utcDayOf(input.evaluatedAt) &&
        evidence.daily_floor !== null &&
        evidence.trailing_floor !== null
          ? { dailyFloor: evidence.daily_floor, trailingFloor: evidence.trailing_floor }
          : null;
      const policy = evaluateChallengeCompletion({
        challengeStatus: row.challenge_status,
        phaseStatus: row.phase_status,
        attemptStatus: row.attempt_status,
        tradingAccountStatus: row.trading_account_status,
        startingBalance: evidence.starting_balance,
        profitTargetPct: evidence.profit_target_pct,
        equity: evidence.equity,
        settledBalance: evidence.settled_balance,
        openPositionCount: evidence.open_position_count,
        pendingOrderCount: evidence.pending_order_count,
        totalNetProfit: evidence.total_net_profit,
        consistencyPct,
        qualification: {
          consistencyLimitPercent: evidence.consistency_limit_percent,
          tradingDays: evidence.trading_days,
          profitableDays: evidence.profitable_days,
          greenDays: evidence.qualifying_days,
          qualifyingDays: evidence.qualifying_days,
          profitableWeeks: evidence.profitable_weeks,
          journeyTradingDays: evidence.journey_trading_days,
          minimumTradingDays: evidence.minimum_trading_days,
          requiredProfitableDays: evidence.required_profitable_days,
          requiredGreenDays: evidence.required_green_days,
          qualifyingDayPercent: evidence.qualifying_day_percent,
          requiredProfitableWeeks: evidence.required_profitable_weeks,
          journeyMinimumTradingDays: evidence.journey_minimum_trading_days,
          specialRuleType: evidence.special_rule_type,
          averagePlannedRiskPercent: evidence.average_planned_risk_percent,
          allIdeasHaveValidStopLoss: evidence.all_ideas_have_valid_stop_loss,
          worstDayPercent: evidence.worst_day_percent,
          precisionAveragePlannedRiskPercentLimit: evidence.precision_average_planned_risk_percent,
          precisionMaxBestDayPercent: evidence.precision_max_best_day_percent,
          precisionMaxSingleDayLossPercent: evidence.precision_max_single_day_loss_percent,
        },
        terminalBreachExists,
        riskFloors,
        deadlineAt: row.deadline_at,
        qualifyingExecutionAt: qualifiedAt,
      });
      if (policy.type === "NOT_ELIGIBLE") {
        // Only the missing current-day floors stand between the account and qualification: this
        // is not a determinate "no". Throw so the Worker retries with backoff instead of
        // acknowledging (and losing) the trigger while the boundary capture is still pending.
        if (policy.reasons.length === 1 && policy.reasons[0] === "RISK_STATE_UNAVAILABLE") {
          throw challengeError(
            "CHALLENGE_COMPLETION_EVIDENCE_INCOMPLETE",
            "Current-day risk floors are unavailable; qualification is deferred",
          );
        }
        return { type: "NOT_ELIGIBLE", reasons: policy.reasons };
      }
      if (policy.type !== "ELIGIBLE") return { type: policy.type };
      if (row.started_at === null) {
        return { type: "NOT_ELIGIBLE", reasons: ["EVALUATION_CLOCK_NOT_STARTED"] };
      }

      const sourceVersions = versions(row);
      const snapshot = buildChallengeEligibilitySnapshot({
        challengeId: row.challenge_id,
        phaseId: row.phase_id,
        attemptId: row.attempt_id,
        tradingAccountId: row.trading_account_id,
        publicAccountId: row.public_account_id,
        challengeType: row.challenge_type,
        phaseNumber: row.phase_number,
        attemptNumber: row.attempt_number,
        ruleSnapshotVersion: row.rule_snapshot_version,
        ...(evidence.purchased_rule_version_id === null || evidence.purchased_rule_version === null
          ? {}
          : {
              purchasedRule: {
                ruleVersionId: evidence.purchased_rule_version_id,
                ruleVersion: evidence.purchased_rule_version,
                durationDays: evidence.purchased_duration_days,
              },
            }),
        startingBalance: evidence.starting_balance,
        settledBalance: evidence.settled_balance,
        equity: evidence.equity,
        totalNetProfit: evidence.total_net_profit,
        profitTargetPct: evidence.profit_target_pct,
        requiredProfit: policy.requiredProfit,
        brokerTradingDay: evidence.broker_trading_day,
        highestProfitableDay: evidence.highest_profitable_day,
        consistencyPct,
        scalpingRealizedNetProfit: evidence.scalping_realized_net_profit,
        scalpingPct: evidence.scalping_pct,
        scalpingCompletionHold: evidence.completion_hold,
        dailyReference: evidence.daily_reference,
        dailyFloor: evidence.daily_floor,
        highestBalance: evidence.highest_balance,
        trailingFloor: evidence.trailing_floor,
        newsWarningCount: evidence.news_warning_count,
        newsViolationCount: evidence.news_violation_count,
        terminalBreachExists,
        openPositionCount: evidence.open_position_count,
        pendingOrderCount: evidence.pending_order_count,
        startedAt: row.started_at,
        deadlineAt: row.deadline_at,
        qualifyingExecutionAt: qualifiedAt,
        evaluatedAt: input.evaluatedAt,
        sourceVersions: {
          challenge: sourceVersions.challenge,
          attempt: sourceVersions.attempt,
          account: sourceVersions.account,
          profitAggregate: toBigInt(evidence.profit_version),
          scalpingAggregate: toBigInt(evidence.scalping_version),
          drawdown: evidence.drawdown_version === null ? null : toBigInt(evidence.drawdown_version),
        },
      });
      const lifecycle = await transitionToPendingAdminReview(
        transaction,
        row,
        snapshot,
        input.evaluatedAt,
      );
      return { type: "REQUESTED", lifecycle, eligibilitySnapshot: snapshot };
    });
  }

  async submitReview(input: SubmitReviewPersistenceInput): Promise<ChallengeReviewResult> {
    const outcome = await withTransaction<ChallengeReviewResult | { terminalRefusal: true }>(
      this.database.pool,
      async (transaction) => {
        const claimed = await transaction.query(
          `INSERT INTO idempotency_records
           (scope, idempotency_key, actor_type, actor_id, request_fingerprint, status,
            created_at, updated_at)
         VALUES ('CHALLENGE_ADMIN_REVIEW', $1, 'ADMIN', $2, $3, 'IN_PROGRESS', $4, $4)
         ON CONFLICT (scope, idempotency_key) DO NOTHING`,
          [input.idempotencyKey, input.adminId, input.requestFingerprint, input.reviewedAt],
        );
        if (claimed.rowCount === 0) {
          const existing = await transaction.query<IdempotencyRow>(
            `SELECT request_fingerprint, status, result_reference_id, response_snapshot
             FROM idempotency_records
            WHERE scope = 'CHALLENGE_ADMIN_REVIEW' AND idempotency_key = $1
            FOR UPDATE`,
            [input.idempotencyKey],
          );
          const record = existing.rows[0];
          if (record === undefined || record.request_fingerprint !== input.requestFingerprint) {
            throw challengeError("IDEMPOTENCY_CONFLICT", "Idempotency key payload differs");
          }
          if (record.status !== "COMPLETED" || record.result_reference_id === null) {
            throw challengeError("STATE_CONFLICT", "Review idempotency operation is incomplete");
          }
          if (record.response_snapshot?.["terminalRefusal"] === true)
            return { terminalRefusal: true };
          const review = await transaction.query<ReviewReplayRow>(
            `SELECT decision, challenge_phase_attempt_id
             FROM challenge_reviews
            WHERE id = $1`,
            [record.result_reference_id],
          );
          const replay = review.rows[0];
          if (replay === undefined) {
            throw challengeError("STATE_CONFLICT", "Review idempotency result is missing");
          }
          const responseAttemptId = record.response_snapshot?.["attemptId"];
          await recordAdminAuditEvent(transaction, {
            after: {
              decision: replay.decision,
              reviewId: record.result_reference_id,
              idempotentReplay: true,
            },
          });
          return {
            reviewId: record.result_reference_id as ChallengeReviewId,
            lifecycle: lifecycleResult(
              await loadLifecycle(
                transaction,
                typeof responseAttemptId === "string"
                  ? responseAttemptId
                  : replay.challenge_phase_attempt_id,
                false,
              ),
            ),
            decision: replay.decision,
            replayed: true,
          };
        }

        // Mapped accounts take the lifecycle authority first (canonical order, design 8).
        const lifecycle = await lockMappedLifecycle(transaction, input.attemptId);
        // Phase 8 fence: a stale lifecycle version is refused before any deadline or state effect.
        if (input.expected !== undefined) assertExpectedLifecycleVersion(lifecycle, input.expected);
        else if (lifecycle !== null && input.requireFenceForMapped === true)
          throw challengeError(
            "STATE_CONFLICT",
            "A lifecycle-mapped attempt needs the reviewed attempt, phase and lifecycle versions",
          );
        if (lifecycle !== null && input.decision === "APPROVE") {
          const deadline = await enforceLifecycleDeadlines(transaction, lifecycle, {
            coverage: await readSubscriptionCoverage(transaction, lifecycle, { lock: true }),
          });
          if (deadline.kind === "TERMINAL_COMMITTED" || deadline.kind === "ALREADY_TERMINAL") {
            // Persist a replayable refusal; throwing in this transaction would undo terminality.
            await transaction.query(
              `UPDATE idempotency_records SET status='COMPLETED',
                result_reference_type='AccountLifecycle', result_reference_id=$2,
                response_snapshot=$3::jsonb, updated_at=$4
              WHERE scope='CHALLENGE_ADMIN_REVIEW' AND idempotency_key=$1`,
              [
                input.idempotencyKey,
                lifecycle.id,
                JSON.stringify({ terminalRefusal: true }),
                input.reviewedAt,
              ],
            );
            return { terminalRefusal: true };
          }
        }
        const row = await loadLifecycle(transaction, input.attemptId, true);
        if (input.expected !== undefined) assertExpectedAttempt(row, input.expected);
        assertReviewable(row.attempt_status as AttemptStatus);
        // Approval passes the phase; HOLD and REJECT remain available while risk is unresolved.
        if (input.decision === "APPROVE")
          await assertAccountRiskSettled(transaction, row.trading_account_id);
        const evidence = await transaction.query<ReviewRequestRow>(
          `SELECT eligibility_snapshot
           FROM challenge_review_requests
          WHERE challenge_phase_attempt_id = $1`,
          [input.attemptId],
        );
        const request = evidence.rows[0];
        if (request === undefined) {
          throw challengeError(
            "CHALLENGE_ATTEMPT_NOT_REVIEWABLE",
            "Review request evidence is missing",
          );
        }
        await transaction.query(
          `INSERT INTO challenge_reviews
           (id, challenge_phase_attempt_id, admin_id, decision, reason, notes,
            eligibility_snapshot, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)`,
          [
            input.reviewId,
            input.attemptId,
            input.adminId,
            input.decision,
            input.reason,
            input.notes ?? null,
            JSON.stringify(request.eligibility_snapshot),
            input.reviewedAt,
          ],
        );

        if (input.decision === "HOLD") {
          await this.applyReviewState(transaction, row, "HELD", input.reviewedAt, null);
          await appendOutbox(
            transaction,
            "ChallengePhaseHeld",
            row.challenge_id,
            this.reviewEventPayload(row, input, false, "HELD"),
            input.reviewedAt,
          );
        } else if (input.decision === "REJECT") {
          await this.applyReviewState(
            transaction,
            row,
            "FAILED",
            input.reviewedAt,
            ADMIN_REJECTION_REASON,
          );
          await appendOutbox(
            transaction,
            "ChallengePhaseRejected",
            row.challenge_id,
            this.reviewEventPayload(row, input, false, "FAILED"),
            input.reviewedAt,
          );
        } else {
          await this.applyApproval(transaction, row, input, lifecycle);
        }

        const result = lifecycleResult(await loadLifecycle(transaction, row.attempt_id, false));
        await transaction.query(
          `UPDATE idempotency_records
            SET status = 'COMPLETED', result_reference_type = 'ChallengeReview',
                result_reference_id = $2, response_snapshot = $3::jsonb, updated_at = $4
          WHERE scope = 'CHALLENGE_ADMIN_REVIEW' AND idempotency_key = $1
            AND status = 'IN_PROGRESS'`,
          [
            input.idempotencyKey,
            input.reviewId,
            JSON.stringify({
              reviewId: input.reviewId,
              challengeId: result.challengeId,
              attemptId: result.attemptId,
              decision: input.decision,
            }),
            input.reviewedAt,
          ],
        );
        await recordAdminAuditEvent(transaction, {
          before: { attemptStatus: row.attempt_status },
          after: {
            decision: input.decision,
            reason: input.reason,
            reviewId: input.reviewId,
            challengeId: result.challengeId,
            resultingAttemptId: result.attemptId,
          },
        });
        return {
          reviewId: input.reviewId,
          lifecycle: result,
          decision: input.decision,
          replayed: false,
        };
      },
    );
    if ("terminalRefusal" in outcome)
      throw challengeError("STATE_CONFLICT", "A terminal evaluation cannot be approved");
    return outcome;
  }

  private reviewEventPayload(
    row: LifecycleRow,
    input: SubmitReviewPersistenceInput,
    isFinalPhase: boolean,
    challengeStatus: string,
  ): JsonObject {
    return {
      challengeId: row.challenge_id,
      phaseId: row.phase_id,
      attemptId: row.attempt_id,
      phaseNumber: row.phase_number,
      isFinalPhase,
      challengeStatus,
      reviewedAt: jsonDate(input.reviewedAt),
      ...(input.decision === "APPROVE" ? { approvedAt: jsonDate(input.reviewedAt) } : {}),
      adminId: input.adminId,
    };
  }

  private async applyReviewState(
    transaction: DatabaseTransaction,
    row: LifecycleRow,
    status: "HELD" | "FAILED",
    changedAt: Date,
    failureReason: string | null,
  ): Promise<void> {
    const currentVersions = versions(row);
    const attempt = await transaction.query(
      `UPDATE challenge_phase_attempts
          SET status = $2,
              failed_at = CASE WHEN $2 = 'FAILED' THEN $3 ELSE failed_at END,
              failure_reason = CASE WHEN $2 = 'FAILED' THEN $4 ELSE failure_reason END,
              version = version + 1
        WHERE id = $1 AND status IN ('PENDING_ADMIN_REVIEW', 'HELD') AND version = $5`,
      [row.attempt_id, status, changedAt, failureReason, currentVersions.attempt.toString()],
    );
    const phase = await transaction.query(
      `UPDATE challenge_phases SET status = $2
        WHERE id = $1 AND status IN ('PENDING_ADMIN_REVIEW', 'HELD')`,
      [row.phase_id, status],
    );
    const challenge = await transaction.query(
      `UPDATE challenges
          SET status = $2,
              failed_at = CASE WHEN $2 = 'FAILED' THEN $3 ELSE failed_at END,
              version = version + 1
        WHERE id = $1 AND status IN ('PENDING_ADMIN_REVIEW', 'HELD') AND version = $4`,
      [row.challenge_id, status, changedAt, currentVersions.challenge.toString()],
    );
    if (attempt.rowCount !== 1 || phase.rowCount !== 1 || challenge.rowCount !== 1) {
      throw challengeError("RESOURCE_VERSION_CONFLICT", "Review state changed concurrently");
    }
  }

  private async applyApproval(
    transaction: DatabaseTransaction,
    row: LifecycleRow,
    input: SubmitReviewPersistenceInput,
    lifecycle: LockedAccountLifecycle | null,
  ): Promise<void> {
    const currentVersions = versions(row);
    const attempt = await transaction.query(
      `UPDATE challenge_phase_attempts
          SET status = 'PASSED', completed_at = $2, version = version + 1
        WHERE id = $1 AND status IN ('PENDING_ADMIN_REVIEW', 'HELD') AND version = $3`,
      [row.attempt_id, input.reviewedAt, currentVersions.attempt.toString()],
    );
    const phase = await transaction.query(
      `UPDATE challenge_phases
          SET status = 'PASSED', completed_at = $2
        WHERE id = $1 AND status IN ('PENDING_ADMIN_REVIEW', 'HELD')`,
      [row.phase_id, input.reviewedAt],
    );
    if (attempt.rowCount !== 1 || phase.rowCount !== 1) {
      throw challengeError("RESOURCE_VERSION_CONFLICT", "Approval state changed concurrently");
    }

    // A mapped (rolling) challenge approves only an attempt whose qualification is RECONCILED:
    // the Phase 6 phase advance hands over to the next phase; the final pass completes the lifecycle.
    if (lifecycle !== null) {
      await assertQualificationReconciled(transaction, row.attempt_id);
      if (row.phase_number < phaseCount(row.challenge_type)) {
        await appendOutbox(
          transaction,
          "ChallengePhaseApproved",
          row.challenge_id,
          this.reviewEventPayload(row, input, false, "ACTIVE"),
          input.reviewedAt,
        );
        await advanceEvaluationPhase(transaction, row, lifecycle, {
          reviewedAt: input.reviewedAt,
          adminId: input.adminId,
          helpers: { insertPendingAttemptState, activatePendingAttempt, appendOutbox },
        });
        return;
      }
    }
    // A One-Step challenge has exactly one phase; approving any other phase fails closed.
    if (row.phase_number !== phaseCount(row.challenge_type)) {
      throw challengeError("STATE_CONFLICT", "Final phase has no next activation plan");
    }
    const challenge = await transaction.query(
      `UPDATE challenges
          SET status = 'PASSED', completed_at = $2, version = version + 1
        WHERE id = $1 AND status IN ('PENDING_ADMIN_REVIEW', 'HELD') AND version = $3`,
      [row.challenge_id, input.reviewedAt, currentVersions.challenge.toString()],
    );
    if (challenge.rowCount !== 1) {
      throw challengeError("RESOURCE_VERSION_CONFLICT", "Challenge approval state changed");
    }
    await transaction.query(
      `INSERT INTO kyc_cases
         (id,user_id,trigger_type,source_challenge_id,status,created_at,submitted_at,
          reviewed_at,version)
       SELECT $1,user_id,'CHALLENGE',id,'REQUIRED',$2,NULL,NULL,0
         FROM challenges WHERE id=$3
       ON CONFLICT (source_challenge_id) WHERE trigger_type='CHALLENGE' DO NOTHING`,
      [randomUUID(), input.reviewedAt, row.challenge_id],
    );
    if (lifecycle !== null) await completeAccountLifecycle(transaction, lifecycle);
    await appendOutbox(
      transaction,
      "ChallengePhaseApproved",
      row.challenge_id,
      this.reviewEventPayload(row, input, true, "PASSED"),
      input.reviewedAt,
    );
  }

  private async challengeUserId(
    transaction: DatabaseTransaction,
    challengeId: string,
  ): Promise<string> {
    const result = await transaction.query<{ user_id: string } & Record<string, unknown>>(
      "SELECT user_id FROM challenges WHERE id = $1",
      [challengeId],
    );
    const row = result.rows[0];
    if (row === undefined) throw challengeError("CHALLENGE_NOT_FOUND", "Challenge was not found");
    return row.user_id;
  }

  expireAttempt(input: ExpireAttemptPersistenceInput): Promise<ChallengeLifecycleResult> {
    return withTransaction(this.database.pool, async (transaction) => {
      const row = await loadLifecycle(transaction, input.attemptId, true);
      if (row.attempt_status === "EXPIRED") return lifecycleResult(row);
      if (row.attempt_status !== "ACTIVE") {
        throw challengeError("CHALLENGE_ATTEMPT_NOT_ACTIVE", "Only an ACTIVE attempt may expire");
      }
      if (row.deadline_at === null || input.expiredAt.getTime() < row.deadline_at.getTime()) {
        throw challengeError("CHALLENGE_NOT_ACTIVE", "Challenge deadline has not been reached");
      }
      const currentVersions = versions(row);
      const attempt = await transaction.query(
        `UPDATE challenge_phase_attempts
            SET status = 'EXPIRED', failed_at = $2, failure_reason = $3, version = version + 1
          WHERE id = $1 AND status = 'ACTIVE' AND version = $4`,
        [
          row.attempt_id,
          input.expiredAt,
          DEADLINE_EXPIRY_REASON,
          currentVersions.attempt.toString(),
        ],
      );
      const phase = await transaction.query(
        "UPDATE challenge_phases SET status = 'EXPIRED' WHERE id = $1 AND status = 'ACTIVE'",
        [row.phase_id],
      );
      const challenge = await transaction.query(
        `UPDATE challenges
            SET status = 'EXPIRED', failed_at = $2, version = version + 1
          WHERE id = $1 AND status = 'ACTIVE' AND version = $3`,
        [row.challenge_id, input.expiredAt, currentVersions.challenge.toString()],
      );
      const account = await transaction.query(
        `UPDATE trading_accounts
            SET status = 'LOCKED', lock_reason = $2, updated_at = $3, version = version + 1
          WHERE id = $1 AND status = 'ACTIVE' AND version = $4`,
        [
          row.trading_account_id,
          DEADLINE_EXPIRY_REASON,
          input.expiredAt,
          currentVersions.account.toString(),
        ],
      );
      if (
        attempt.rowCount !== 1 ||
        phase.rowCount !== 1 ||
        challenge.rowCount !== 1 ||
        account.rowCount !== 1
      ) {
        throw challengeError("RESOURCE_VERSION_CONFLICT", "Expiry state changed concurrently");
      }
      await appendOutbox(
        transaction,
        "ChallengeExpired",
        row.challenge_id,
        {
          challengeId: row.challenge_id,
          phaseId: row.phase_id,
          attemptId: row.attempt_id,
          expiredAt: jsonDate(input.expiredAt),
        },
        input.expiredAt,
      );
      return lifecycleResult(await loadLifecycle(transaction, input.attemptId, false));
    });
  }

  applyAuthorizedReset(input: ApplyResetPersistenceInput): Promise<ChallengeLifecycleResult> {
    return withTransaction(this.database.pool, async (transaction) => {
      const claimed = await transaction.query(
        `INSERT INTO idempotency_records
           (scope, idempotency_key, request_fingerprint, status, created_at, updated_at)
         VALUES ('CHALLENGE_RESET_APPLY', $1, $2, 'IN_PROGRESS', $3, $3)
         ON CONFLICT (scope, idempotency_key) DO NOTHING`,
        [input.authorizationId, input.requestFingerprint, input.appliedAt],
      );
      if (claimed.rowCount === 0) {
        const existing = await transaction.query<IdempotencyRow>(
          `SELECT request_fingerprint, status, result_reference_id, response_snapshot
             FROM idempotency_records
            WHERE scope = 'CHALLENGE_RESET_APPLY' AND idempotency_key = $1
            FOR UPDATE`,
          [input.authorizationId],
        );
        const record = existing.rows[0];
        if (record === undefined || record.request_fingerprint !== input.requestFingerprint) {
          throw challengeError("IDEMPOTENCY_CONFLICT", "Reset authorization payload differs");
        }
        if (record.status !== "COMPLETED" || record.result_reference_id === null) {
          throw challengeError("STATE_CONFLICT", "Reset idempotency operation is incomplete");
        }
        return lifecycleResult(await loadLifecycle(transaction, record.result_reference_id, false));
      }

      const row = await loadLifecycle(transaction, input.failedAttemptId, true);
      assertResetEligible(row.attempt_status as AttemptStatus);
      // OI-9 / FQ-4: resets are not part of the rolling model until decided; legacy is unchanged.
      const rolling = await transaction.query(
        "SELECT 1 FROM account_lifecycle_accounts WHERE trading_account_id = $1",
        [row.trading_account_id],
      );
      if (rolling.rowCount !== 0)
        throw challengeError(
          "STATE_CONFLICT",
          "Evaluation resets are not available for rolling accounts",
        );
      // A replacement account is a lifecycle benefit of the failed account.
      await assertNoPendingAccountRiskHold(transaction, row.trading_account_id);
      if (row.challenge_status !== "FAILED" || row.phase_status !== "FAILED") {
        throw challengeError("CHALLENGE_RESET_NOT_ALLOWED", "FAILED phase is no longer resettable");
      }
      const plan = input.resetPlan(lifecycleResult(row));
      const userId = await this.challengeUserId(transaction, row.challenge_id);
      await transaction.query(
        `INSERT INTO trading_accounts
           (id, user_id, public_account_id, purpose, currency, starting_balance, balance,
            equity_snapshot, floating_pnl_snapshot, realized_pnl_snapshot, used_margin_snapshot,
            status, lock_reason, rule_snapshot, rule_snapshot_version, created_at, updated_at, version)
         VALUES ($1, $2, $3, 'CHALLENGE', 'USD', $4, $4, $4, 0, 0, 0,
                 'PENDING', NULL, $5::jsonb, $6, $7, $7, 0)`,
        [
          plan.tradingAccountId,
          userId,
          plan.publicAccountId,
          row.original_account_size,
          JSON.stringify(row.rule_snapshot),
          row.rule_snapshot_version,
          input.appliedAt,
        ],
      );
      await transaction.query(
        `INSERT INTO challenge_phase_attempts
           (id, challenge_phase_id, attempt_number, trading_account_id, public_account_id,
            base_public_number, started_at, deadline_at, status, created_at, version)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'PENDING', $9, 0)`,
        [
          plan.attemptId,
          row.phase_id,
          row.attempt_number + 1,
          plan.tradingAccountId,
          plan.publicAccountId,
          toBigInt(row.base_public_number).toString(),
          plan.startedAt,
          plan.deadlineAt,
          input.appliedAt,
        ],
      );
      await transaction.query(
        `INSERT INTO challenge_profit_aggregates
           (challenge_phase_attempt_id, total_net_profit, highest_profitable_day,
            consistency_pct, updated_at, version)
         VALUES ($1, 0, 0, NULL, $2, 0)`,
        [plan.attemptId, input.appliedAt],
      );
      await transaction.query(
        `INSERT INTO challenge_scalping_aggregates
           (challenge_phase_attempt_id, scalping_realized_net_profit, total_net_profit,
            scalping_pct, completion_hold, updated_at, version)
         VALUES ($1, 0, 0, NULL, false, $2, 0)`,
        [plan.attemptId, input.appliedAt],
      );
      const pending = lifecycleResult(await loadLifecycle(transaction, plan.attemptId, false));
      await plan.bootstrap(activationContext(transaction), pending);
      await activatePendingAttempt(transaction, {
        phaseId: row.phase_id,
        attemptId: plan.attemptId,
        tradingAccountId: plan.tradingAccountId,
        activatedAt: input.appliedAt,
        activatePhase: false,
      });
      const phase = await transaction.query(
        "UPDATE challenge_phases SET status = 'ACTIVE' WHERE id = $1 AND status = 'FAILED'",
        [row.phase_id],
      );
      const challenge = await transaction.query(
        `UPDATE challenges SET status = 'ACTIVE', failed_at = NULL, version = version + 1
          WHERE id = $1 AND status = 'FAILED' AND version = $2`,
        [row.challenge_id, versions(row).challenge.toString()],
      );
      if (phase.rowCount !== 1 || challenge.rowCount !== 1) {
        throw challengeError("RESOURCE_VERSION_CONFLICT", "Reset state changed concurrently");
      }
      await appendOutbox(
        transaction,
        "ChallengeResetApplied",
        row.challenge_id,
        {
          challengeId: row.challenge_id,
          phaseId: row.phase_id,
          previousAttemptId: row.attempt_id,
          attemptId: plan.attemptId,
          attemptNumber: row.attempt_number + 1,
          authorizationId: plan.authorizationId,
          appliedAt: jsonDate(input.appliedAt),
        },
        input.appliedAt,
      );
      const result = lifecycleResult(await loadLifecycle(transaction, plan.attemptId, false));
      await transaction.query(
        `UPDATE idempotency_records
            SET status = 'COMPLETED', result_reference_type = 'ChallengePhaseAttempt',
                result_reference_id = $2, response_snapshot = $3::jsonb, updated_at = $4
          WHERE scope = 'CHALLENGE_RESET_APPLY' AND idempotency_key = $1
            AND status = 'IN_PROGRESS'`,
        [
          input.authorizationId,
          plan.attemptId,
          JSON.stringify({
            challengeId: result.challengeId,
            phaseId: result.phaseId,
            attemptId: result.attemptId,
          }),
          input.appliedAt,
        ],
      );
      return result;
    });
  }
}
