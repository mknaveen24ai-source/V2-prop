import type { JsonObject } from "@propfirm/contracts/api";
import {
  allocateDisplayNumber,
  assertAccountRiskSettled,
  lockAccountsAndAssertRiskSettled,
  withTransaction,
  type DatabaseClient,
  type DatabaseTransaction,
} from "@propfirm/database";
import type {
  ActivateFundedAccountPersistenceInput,
  CreateFundedAccountPersistenceInput,
  FundedAccountResult,
  FundedActivationResult,
  FundedActivationTransaction,
  FundedPersistencePort,
  ScalingReviewResult,
  SelectFundedModePersistenceInput,
  SubmitScalingReviewPersistenceInput,
  TransactionBoundFundedActivationPersistencePort,
} from "../application/index.js";
import {
  FUNDED_DISPLAY_NUMBER_NAMESPACE,
  FUNDED_STATIC_DRAWDOWN_PCT,
  assertFundedModeSelection,
  assertFundedRuleSnapshot,
  assertInitialActivation,
  formatFundedPublicAccountId,
  fundedError,
  fundedStaticFloor,
  initialScalingBootstrap,
  normalizeFundedDecimal,
  reviewCycleForBaseline,
  type FundedMode,
  type ScalingReviewDecision,
} from "../domain/index.js";

interface ChallengeAuthorityRow extends Record<string, unknown> {
  readonly id: string;
  readonly user_id: string;
  readonly original_account_size: string;
  readonly status: string;
}

interface KycAuthorityRow extends Record<string, unknown> {
  readonly id: string;
  readonly user_id: string;
  readonly trigger_type: string;
  readonly source_challenge_id: string | null;
  readonly status: string;
}

interface FundedAccountRow extends Record<string, unknown> {
  readonly id: string;
  readonly user_id: string;
  readonly source_challenge_id: string;
  readonly source_challenge_user_id: string;
  readonly public_account_id: string;
  readonly public_number: string | bigint;
  readonly mode: FundedMode | null;
  readonly original_funded_size: string;
  readonly current_funded_size: string;
  readonly status: string;
  readonly activated_at: Date | null;
  readonly failed_at: Date | null;
  readonly version: string | bigint;
}

interface ModeSelectionRow extends Record<string, unknown> {
  readonly funded_account_id: string;
  readonly mode: FundedMode;
  readonly selected_by_user_id: string;
  readonly selected_at: Date;
}

interface ActiveInstanceRow extends Record<string, unknown> {
  readonly instance_id: string;
  readonly funded_account_id: string;
  readonly trading_account_id: string;
  readonly instance_number: number;
  readonly instance_status: string;
  readonly started_at: Date;
  readonly ended_at: Date | null;
  readonly trading_user_id: string;
  readonly trading_public_account_id: string;
  readonly purpose: string;
  readonly trading_status: string;
  readonly starting_balance: string;
  readonly rule_snapshot: JsonObject;
  readonly rule_snapshot_version: number;
}

interface CountRow extends Record<string, unknown> {
  readonly count: number;
}

interface FundedLimitRow extends Record<string, unknown> {
  readonly max_funded_accounts_per_user: number;
}

interface ScalingProgressRow extends Record<string, unknown> {
  readonly funded_account_id: string;
  readonly current_scale_level: number;
  readonly current_baseline: string;
  readonly generation_number: number;
  readonly paid_qualifying_payout_count: number;
  readonly version: string | bigint;
}

interface ScalingGenerationRow extends Record<string, unknown> {
  readonly id: string;
  readonly funded_account_id: string;
  readonly scale_level: number;
  readonly generation_number: number;
  readonly baseline: string;
  readonly ended_at: Date | null;
}

interface ScalingReviewReplayRow extends Record<string, unknown> {
  readonly id: string;
  readonly funded_account_id: string;
  readonly generation_id: string;
  readonly from_level: number;
  readonly from_size: string;
  readonly proposed_level: number;
  readonly proposed_size: string;
  readonly decision: ScalingReviewDecision;
  readonly admin_id: string;
  readonly reason: string;
  readonly risk_snapshot: JsonObject;
}

const fundedActivationTransactions = new WeakMap<
  FundedActivationTransaction,
  DatabaseTransaction
>();

export function fundedActivationTransactionForDatabaseTransaction(
  transaction: DatabaseTransaction,
): FundedActivationTransaction {
  const context = Object.freeze({ kind: "FUNDED_ACTIVATION_TRANSACTION" as const });
  fundedActivationTransactions.set(context, transaction);
  return context;
}

function databaseTransactionForFundedActivation(
  context: FundedActivationTransaction,
): DatabaseTransaction {
  const transaction = fundedActivationTransactions.get(context);
  if (transaction === undefined) {
    throw fundedError(
      "FUNDED_TRANSACTION_INVALID",
      "Invalid Funded activation transaction capability",
    );
  }
  return transaction;
}

function toBigInt(value: string | bigint): bigint {
  return typeof value === "bigint" ? value : BigInt(value);
}

function sameDecimal(left: string, right: string): boolean {
  return normalizeFundedDecimal(left) === normalizeFundedDecimal(right);
}

function fundedResult(row: FundedAccountRow): FundedAccountResult {
  return Object.freeze({
    fundedAccountId: row.id,
    userId: row.user_id,
    sourceChallengeId: row.source_challenge_id,
    publicAccountId: row.public_account_id,
    publicNumber: toBigInt(row.public_number),
    mode: row.mode,
    originalFundedSize: row.original_funded_size,
    currentFundedSize: row.current_funded_size,
    status: row.status,
    activatedAt: row.activated_at,
    failedAt: row.failed_at,
    version: toBigInt(row.version),
  });
}

const FUNDED_ACCOUNT_SELECT = `
SELECT f.id,
       f.user_id,
       f.source_challenge_id,
       c.user_id AS source_challenge_user_id,
       f.public_account_id,
       f.public_number,
       f.mode,
       f.original_funded_size,
       f.current_funded_size,
       f.status,
       f.activated_at,
       f.failed_at,
       f.version
  FROM funded_accounts f
  JOIN challenges c ON c.id = f.source_challenge_id`;

async function loadFundedAccount(
  transaction: DatabaseTransaction,
  fundedAccountId: string,
  lock: boolean,
): Promise<FundedAccountRow> {
  const result = await transaction.query<FundedAccountRow>(
    `${FUNDED_ACCOUNT_SELECT} WHERE f.id = $1${lock ? " FOR UPDATE OF f" : ""}`,
    [fundedAccountId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw fundedError("FUNDED_ACCOUNT_NOT_FOUND", "Funded account was not found");
  }
  if (row.user_id !== row.source_challenge_user_id) {
    throw fundedError(
      "FUNDED_OWNERSHIP_INTEGRITY_ERROR",
      "Funded account owner differs from its source Challenge owner",
    );
  }
  return row;
}

async function appendOutbox(
  transaction: DatabaseTransaction,
  id: string,
  eventType: string,
  aggregateId: string,
  payload: JsonObject,
  occurredAt: Date,
): Promise<void> {
  await transaction.query(
    `INSERT INTO outbox_messages
       (id, event_type, aggregate_type, aggregate_id, payload, created_at, available_at,
        published_at, attempt_count)
     VALUES ($1, $2, 'FundedAccount', $3, $4::jsonb, $5, $5, NULL, 0)`,
    [id, eventType, aggregateId, JSON.stringify(payload), occurredAt],
  );
}

function assertOwner(row: FundedAccountRow, userId: string): void {
  if (row.user_id !== userId) {
    throw fundedError("FUNDED_OWNERSHIP_MISMATCH", "Funded account does not belong to this user");
  }
}

async function loadModeSelection(
  transaction: DatabaseTransaction,
  fundedAccountId: string,
): Promise<ModeSelectionRow | undefined> {
  const result = await transaction.query<ModeSelectionRow>(
    `SELECT funded_account_id, mode, selected_by_user_id, selected_at
       FROM funded_mode_selections
      WHERE funded_account_id = $1`,
    [fundedAccountId],
  );
  return result.rows[0];
}

class FundedAuthorityChangedError extends Error {}

// Local lifecycle authority helper; funded-only operations retain their existing loader.
async function lockLifecycleAuthority(transaction: DatabaseTransaction, fundedAccountId: string) {
  const discovered = await transaction.query<
    { id: string; trading_account_id: string } & Record<string, unknown>
  >(
    "SELECT id,trading_account_id FROM funded_account_instances WHERE funded_account_id=$1 AND status='ACTIVE'",
    [fundedAccountId],
  );
  if (discovered.rows.length > 1) {
    throw fundedError(
      "FUNDED_ACTIVE_INSTANCE_INTEGRITY_ERROR",
      "Funded account has more than one ACTIVE instance",
    );
  }
  const instance = discovered.rows[0];
  if (instance !== undefined) {
    await transaction.query("SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE", [
      instance.trading_account_id,
    ]);
  }
  const account = await loadFundedAccount(transaction, fundedAccountId, true);
  const current = await transaction.query<
    { id: string; trading_account_id: string } & Record<string, unknown>
  >(
    "SELECT id,trading_account_id FROM funded_account_instances WHERE funded_account_id=$1 AND status='ACTIVE'",
    [fundedAccountId],
  );
  if (current.rows.length > 1) {
    throw fundedError(
      "FUNDED_ACTIVE_INSTANCE_INTEGRITY_ERROR",
      "Funded account has more than one ACTIVE instance",
    );
  }
  if (
    current.rows[0]?.id !== instance?.id ||
    current.rows[0]?.trading_account_id !== instance?.trading_account_id
  ) {
    throw new FundedAuthorityChangedError(
      "Active instance changed during authority discovery; retry transaction",
    );
  }
  return account;
}

async function loadActiveInstance(
  transaction: DatabaseTransaction,
  account: FundedAccountRow,
): Promise<ActiveInstanceRow | undefined> {
  const result = await transaction.query<ActiveInstanceRow>(
    `SELECT i.id AS instance_id,
            i.funded_account_id,
            i.trading_account_id,
            i.instance_number,
            i.status AS instance_status,
            i.started_at,
            i.ended_at,
            t.user_id AS trading_user_id,
            t.public_account_id AS trading_public_account_id,
            t.purpose,
            t.status AS trading_status,
            t.starting_balance,
            t.rule_snapshot,
            t.rule_snapshot_version
       FROM funded_account_instances i
       JOIN trading_accounts t ON t.id = i.trading_account_id
      WHERE i.funded_account_id = $1 AND i.status = 'ACTIVE'
      ORDER BY i.instance_number
      FOR UPDATE OF i`,
    [account.id],
  );
  if (result.rows.length > 1) {
    throw fundedError(
      "FUNDED_ACTIVE_INSTANCE_INTEGRITY_ERROR",
      "Funded account has more than one ACTIVE instance",
    );
  }
  const row = result.rows[0];
  if (row !== undefined) {
    if (
      row.funded_account_id !== account.id ||
      row.trading_user_id !== account.user_id ||
      row.purpose !== "FUNDED" ||
      row.trading_public_account_id !== account.public_account_id
    ) {
      throw fundedError(
        "FUNDED_INSTANCE_OWNERSHIP_INTEGRITY_ERROR",
        "Current Funded instance is attached to an incompatible TradingAccount",
      );
    }
  }
  return row;
}

async function countRows(
  transaction: DatabaseTransaction,
  query: string,
  parameters: readonly unknown[],
): Promise<number> {
  const result = await transaction.query<CountRow>(query, parameters);
  return result.rows[0]?.count ?? 0;
}

async function validateActivationReplay(
  transaction: DatabaseTransaction,
  account: FundedAccountRow,
  instance: ActiveInstanceRow | undefined,
): Promise<FundedActivationResult> {
  if (instance === undefined || instance.instance_number !== 1 || instance.ended_at !== null) {
    throw fundedError(
      "FUNDED_ACTIVATION_INTEGRITY_ERROR",
      "Activated Funded account does not have exactly one valid initial ACTIVE instance",
    );
  }
  if (
    account.mode === null ||
    instance.trading_status !== "ACTIVE" ||
    instance.rule_snapshot_version !== 1 ||
    !sameDecimal(instance.starting_balance, account.original_funded_size)
  ) {
    throw fundedError(
      "FUNDED_ACTIVATION_INTEGRITY_ERROR",
      "Activated Funded TradingAccount evidence is incompatible",
    );
  }
  assertFundedRuleSnapshot(instance.rule_snapshot, account.mode, account.original_funded_size);
  const riskReference = account.original_funded_size;
  let expectedScalingRows = 0;
  if (account.mode === "SCALING") {
    const progressResult = await transaction.query<ScalingProgressRow>(
      `SELECT funded_account_id, current_scale_level, current_baseline, generation_number,
              paid_qualifying_payout_count, version
         FROM scaling_progress
        WHERE funded_account_id = $1`,
      [account.id],
    );
    const progress = progressResult.rows[0];
    if (
      progress === undefined ||
      !sameDecimal(progress.current_baseline, account.current_funded_size)
    ) {
      throw fundedError(
        "FUNDED_ACTIVATION_INTEGRITY_ERROR",
        "Activated Funded scaling progress is incompatible",
      );
    }
    expectedScalingRows = 1;
  }
  const drawdownCount = await countRows(
    transaction,
    `SELECT COUNT(*)::int AS count
       FROM drawdown_states
      WHERE trading_account_id = $1
        AND drawdown_type = 'STATIC'
        AND highest_balance IS NULL
        AND reference_balance = $2
        AND rule_percent = $3
        AND current_floor = $4`,
    [
      instance.trading_account_id,
      riskReference,
      FUNDED_STATIC_DRAWDOWN_PCT,
      fundedStaticFloor(riskReference),
    ],
  );
  const dailyCount = await countRows(
    transaction,
    "SELECT COUNT(*)::int AS count FROM daily_risk_states WHERE trading_account_id = $1",
    [instance.trading_account_id],
  );
  if (drawdownCount !== 1 || dailyCount !== 0) {
    throw fundedError(
      "FUNDED_ACTIVATION_INTEGRITY_ERROR",
      "Activated Funded risk bootstrap evidence is incompatible",
    );
  }
  const scalingCounts = await transaction.query<
    CountRow & { readonly generations: number; readonly cycles: number }
  >(
    `SELECT
       (SELECT COUNT(*)::int FROM scaling_progress WHERE funded_account_id = $1) AS count,
       (SELECT COUNT(*)::int FROM scaling_generations WHERE funded_account_id = $1) AS generations,
       (SELECT COUNT(*)::int
          FROM scaling_cycles c
          JOIN scaling_generations g ON g.id = c.scaling_generation_id
         WHERE g.funded_account_id = $1) AS cycles`,
    [account.id],
  );
  const scaling = scalingCounts.rows[0];
  if (
    scaling === undefined ||
    scaling.count !== expectedScalingRows ||
    (account.mode === "SCALING"
      ? scaling.generations < 1 || scaling.cycles < 1
      : scaling.generations !== 0 || scaling.cycles !== 0)
  ) {
    throw fundedError(
      "FUNDED_ACTIVATION_INTEGRITY_ERROR",
      "Activated Funded scaling bootstrap evidence is incompatible",
    );
  }

  return Object.freeze({
    ...fundedResult(account),
    tradingAccountId: instance.trading_account_id,
    instanceId: instance.instance_id,
    instanceNumber: 1,
    ruleSnapshot: instance.rule_snapshot,
    ruleSnapshotVersion: 1,
  });
}

async function createFundedAccountInTransaction(
  transaction: DatabaseTransaction,
  input: CreateFundedAccountPersistenceInput,
  authoritativeUserId: string,
): Promise<FundedAccountResult> {
  const userLock = await transaction.query<{ id: string } & Record<string, unknown>>(
    "SELECT id FROM users WHERE id = $1 FOR UPDATE",
    [authoritativeUserId],
  );
  if (userLock.rows[0] === undefined) {
    throw fundedError("FUNDED_SOURCE_CHALLENGE_NOT_FOUND", "Source Challenge owner was not found");
  }
  const limitsResult = await transaction.query<FundedLimitRow>(
    "SELECT max_funded_accounts_per_user FROM platform_limits WHERE id = 1",
    [],
  );
  const fundedCap = limitsResult.rows[0]?.max_funded_accounts_per_user;
  if (fundedCap === undefined || limitsResult.rows.length !== 1) {
    throw fundedError(
      "FUNDED_PLATFORM_LIMITS_UNAVAILABLE",
      "Authoritative platform limits are unavailable",
    );
  }
  const activeFundedResult = await transaction.query<CountRow>(
    `SELECT COUNT(*)::int AS count
       FROM funded_accounts
      WHERE user_id = $1
        AND status IN ('PENDING_MODE_SELECTION','PENDING_ACTIVATION','ACTIVE','PAYOUT_LOCKED',
                       'SCALING_REVIEW','HELD','RESET_PENDING')`,
    [authoritativeUserId],
  );
  const activeFundedCount = activeFundedResult.rows[0]?.count ?? 0;
  const challengeResult = await transaction.query<ChallengeAuthorityRow>(
    `SELECT id, user_id, original_account_size, status
       FROM challenges
      WHERE id = $1
      FOR UPDATE`,
    [input.sourceChallengeId],
  );
  const challenge = challengeResult.rows[0];
  if (challenge === undefined) {
    throw fundedError("FUNDED_SOURCE_CHALLENGE_NOT_FOUND", "Source Challenge was not found");
  }
  if (challenge.status !== "PASSED") {
    throw fundedError(
      "FUNDED_SOURCE_CHALLENGE_NOT_PASSED",
      "Funded creation requires a PASSED source Challenge",
    );
  }
  if (challenge.user_id !== authoritativeUserId) {
    throw fundedError("FUNDED_OWNERSHIP_INTEGRITY_ERROR", "Source Challenge owner changed");
  }

  const kycResult = await transaction.query<KycAuthorityRow>(
    `SELECT id, user_id, trigger_type, source_challenge_id, status
       FROM kyc_cases
      WHERE user_id = $1
        AND source_challenge_id = $2
        AND trigger_type = 'CHALLENGE'
      ORDER BY created_at, id
      FOR UPDATE`,
    [challenge.user_id, challenge.id],
  );
  const matchingCases = kycResult.rows;
  if (matchingCases.length === 0) {
    throw fundedError(
      "FUNDED_KYC_NOT_APPROVED",
      "Funded creation requires matching APPROVED Challenge KYC evidence",
    );
  }
  if (matchingCases.length > 1) {
    throw fundedError(
      "FUNDED_KYC_AUTHORITY_AMBIGUOUS",
      "Multiple KYC cases ambiguously authorize the same Challenge",
    );
  }
  if (matchingCases[0]?.status !== "APPROVED") {
    throw fundedError(
      "FUNDED_KYC_NOT_APPROVED",
      "Funded creation requires matching APPROVED Challenge KYC evidence",
    );
  }

  const existingResult = await transaction.query<FundedAccountRow>(
    `${FUNDED_ACCOUNT_SELECT} WHERE f.source_challenge_id = $1`,
    [challenge.id],
  );
  const existing = existingResult.rows[0];
  if (existing !== undefined) {
    if (
      existing.user_id !== challenge.user_id ||
      existing.source_challenge_user_id !== challenge.user_id ||
      !sameDecimal(existing.original_funded_size, challenge.original_account_size)
    ) {
      throw fundedError(
        "FUNDED_CREATION_REPLAY_CONFLICT",
        "Existing Funded root is incompatible with its authoritative Challenge",
      );
    }
    return fundedResult(existing);
  }

  if (activeFundedCount >= fundedCap) {
    throw fundedError("FUNDED_ACCOUNT_CAPACITY_EXCEEDED", "Funded account capacity is full");
  }

  const publicNumber = await allocateDisplayNumber(transaction, FUNDED_DISPLAY_NUMBER_NAMESPACE);
  const publicAccountId = formatFundedPublicAccountId(publicNumber);
  const fundedSize = normalizeFundedDecimal(challenge.original_account_size);
  await transaction.query(
    `INSERT INTO funded_accounts
       (id, user_id, source_challenge_id, public_account_id, public_number, mode,
        original_funded_size, current_funded_size, status, activated_at, failed_at,
        created_at, updated_at, version)
     VALUES ($1, $2, $3, $4, $5, NULL, $6, $6, 'PENDING_MODE_SELECTION', NULL, NULL,
             $7, $7, 0)`,
    [
      input.fundedAccountId,
      challenge.user_id,
      challenge.id,
      publicAccountId,
      publicNumber.toString(),
      fundedSize,
      input.createdAt,
    ],
  );
  await appendOutbox(
    transaction,
    input.outboxMessageId,
    "FundedAccountCreated",
    input.fundedAccountId,
    {
      fundedAccountId: input.fundedAccountId,
      sourceChallengeId: challenge.id,
      userId: challenge.user_id,
      publicAccountId,
      publicNumber: publicNumber.toString(),
      originalFundedSize: fundedSize,
      currentFundedSize: fundedSize,
      status: "PENDING_MODE_SELECTION",
      createdAt: input.createdAt.toISOString(),
    },
    input.createdAt,
  );
  return fundedResult(await loadFundedAccount(transaction, input.fundedAccountId, false));
}

async function selectModeInTransaction(
  transaction: DatabaseTransaction,
  input: SelectFundedModePersistenceInput,
): Promise<FundedAccountResult> {
  const account = await loadFundedAccount(transaction, input.fundedAccountId, true);
  assertOwner(account, input.selectedByUserId);
  const action = assertFundedModeSelection(account.status, account.mode, input.mode);
  const existingSelection = await loadModeSelection(transaction, account.id);

  if (action === "REPLAY") {
    if (
      existingSelection === undefined ||
      existingSelection.mode !== input.mode ||
      existingSelection.selected_by_user_id !== input.selectedByUserId
    ) {
      throw fundedError(
        "FUNDED_MODE_SELECTION_INTEGRITY_ERROR",
        "Persisted Funded mode selection is incompatible",
      );
    }
    return fundedResult(account);
  }
  if (existingSelection !== undefined) {
    throw fundedError(
      "FUNDED_MODE_SELECTION_INTEGRITY_ERROR",
      "Funded mode history exists before root selection state",
    );
  }

  await transaction.query(
    `INSERT INTO funded_mode_selections
       (funded_account_id, mode, selected_by_user_id, selected_at)
     VALUES ($1, $2, $3, $4)`,
    [account.id, input.mode, input.selectedByUserId, input.selectedAt],
  );
  const updated = await transaction.query(
    `UPDATE funded_accounts
        SET mode = $2,
            status = 'PENDING_ACTIVATION',
            updated_at = $3,
            version = version + 1
      WHERE id = $1 AND mode IS NULL AND status = 'PENDING_MODE_SELECTION'`,
    [account.id, input.mode, input.selectedAt],
  );
  if (updated.rowCount !== 1) {
    throw fundedError("FUNDED_MODE_SELECTION_CONFLICT", "Funded mode selection state changed");
  }
  await appendOutbox(
    transaction,
    input.outboxMessageId,
    "FundedModeSelected",
    account.id,
    {
      fundedAccountId: account.id,
      userId: account.user_id,
      mode: input.mode,
      status: "PENDING_ACTIVATION",
      selectedAt: input.selectedAt.toISOString(),
    },
    input.selectedAt,
  );
  return fundedResult(await loadFundedAccount(transaction, account.id, false));
}

/** Funded activation is a benefit of the source evaluation's risk outcome. Its trading accounts
 * are locked first (as challenge-to-funded creation does) and must be settled (C3). */
async function settleSourceEvaluation(transaction: DatabaseTransaction, fundedAccountId: string) {
  const sources = await transaction.query<{ trading_account_id: string } & Record<string, unknown>>(
    `SELECT a.trading_account_id FROM funded_accounts f
       JOIN challenge_phases p ON p.challenge_id=f.source_challenge_id
       JOIN challenge_phase_attempts a ON a.challenge_phase_id=p.id
      WHERE f.id=$1 AND a.trading_account_id IS NOT NULL`,
    [fundedAccountId],
  );
  await lockAccountsAndAssertRiskSettled(
    transaction,
    sources.rows.map((row) => row.trading_account_id),
  );
}

async function activateFundedAccountInTransaction(
  transaction: DatabaseTransaction,
  input: ActivateFundedAccountPersistenceInput,
): Promise<FundedActivationResult> {
  await settleSourceEvaluation(transaction, input.fundedAccountId);
  const account = await lockLifecycleAuthority(transaction, input.fundedAccountId);
  assertOwner(account, input.userId);
  const activeInstance = await loadActiveInstance(transaction, account);
  if (account.status === "ACTIVE") {
    return validateActivationReplay(transaction, account, activeInstance);
  }
  if (activeInstance !== undefined) {
    throw fundedError(
      "FUNDED_ACTIVE_INSTANCE_INTEGRITY_ERROR",
      "Funded account has an ACTIVE instance before initial activation",
    );
  }
  const mode = assertInitialActivation(account.status, account.mode);
  const selection = await loadModeSelection(transaction, account.id);
  if (
    selection === undefined ||
    selection.mode !== mode ||
    selection.selected_by_user_id !== account.user_id
  ) {
    throw fundedError(
      "FUNDED_MODE_SELECTION_INTEGRITY_ERROR",
      "Funded activation requires matching owner mode-selection history",
    );
  }

  if (!sameDecimal(account.current_funded_size, account.original_funded_size)) {
    throw fundedError(
      "FUNDED_ORIGINAL_PRINCIPAL_UNPROVEN",
      "Initial funded balance must equal original principal",
    );
  }
  const plan = input.plan({
    mode,
    currentFundedSize: account.current_funded_size,
    publicAccountId: account.public_account_id,
  });
  if (plan.ruleSnapshotVersion !== 1) {
    throw fundedError("FUNDED_RULE_SNAPSHOT_INVALID", "Funded rule snapshot version must be 1");
  }
  assertFundedRuleSnapshot(plan.ruleSnapshot, mode, account.current_funded_size);
  const balance = normalizeFundedDecimal(account.current_funded_size);
  const floor = fundedStaticFloor(balance);

  await transaction.query(
    `INSERT INTO trading_accounts
       (id, user_id, public_account_id, purpose, currency, starting_balance, balance,
        equity_snapshot, floating_pnl_snapshot, realized_pnl_snapshot, used_margin_snapshot,
        status, lock_reason, rule_snapshot, rule_snapshot_version, created_at, updated_at,
        activated_at, closed_at, version)
     VALUES ($1, $2, $3, 'FUNDED', 'USD', $4, $4, $4, '0.00000000', '0.00000000',
             '0.00000000', 'ACTIVE', NULL, $5::jsonb, 1, $6, $6, $6, NULL, 0)`,
    [
      plan.tradingAccountId,
      account.user_id,
      account.public_account_id,
      balance,
      JSON.stringify(plan.ruleSnapshot),
      input.activatedAt,
    ],
  );
  await transaction.query(
    `INSERT INTO funded_account_instances
       (id, funded_account_id, trading_account_id, instance_number, status, started_at, ended_at)
     VALUES ($1, $2, $3, 1, 'ACTIVE', $4, NULL)`,
    [plan.instanceId, account.id, plan.tradingAccountId, input.activatedAt],
  );
  await transaction.query(
    `INSERT INTO drawdown_states
       (trading_account_id, drawdown_type, highest_balance, reference_balance,
        current_floor, rule_percent, updated_at, version)
     VALUES ($1, 'STATIC', NULL, $2, $3, $4, $5, 0)`,
    [plan.tradingAccountId, balance, floor, FUNDED_STATIC_DRAWDOWN_PCT, input.activatedAt],
  );

  if (mode === "SCALING") {
    const bootstrap = initialScalingBootstrap(balance);
    await transaction.query(
      `INSERT INTO scaling_progress
         (funded_account_id, current_scale_level, current_baseline, generation_number,
          paid_qualifying_payout_count, updated_at, version)
       VALUES ($1, 0, $2, 1, 0, $3, 0)`,
      [account.id, bootstrap.currentBaseline, input.activatedAt],
    );
    await transaction.query(
      `INSERT INTO scaling_generations
         (id, funded_account_id, scale_level, generation_number, baseline, started_at,
          ended_at, end_reason)
       VALUES ($1, $2, 0, 1, $3, $4, NULL, NULL)`,
      [plan.scalingGenerationId, account.id, bootstrap.currentBaseline, input.activatedAt],
    );
    await transaction.query(
      `INSERT INTO scaling_cycles
         (id, scaling_generation_id, cycle_number, baseline, target_profit_pct,
          target_profit_amount, target_equity, status, reached_at, settled_at,
          qualifying_gross_amount, created_at)
       VALUES ($1, $2, 1, $3, $4, $5, $6, 'ACTIVE', NULL, NULL, NULL, $7)`,
      [
        plan.scalingCycleId,
        plan.scalingGenerationId,
        bootstrap.baseline,
        bootstrap.targetProfitPct,
        bootstrap.targetProfitAmount,
        bootstrap.targetEquity,
        input.activatedAt,
      ],
    );
  }

  const activated = await transaction.query(
    `UPDATE funded_accounts
        SET status = 'ACTIVE', activated_at = $2, updated_at = $2, version = version + 1
      WHERE id = $1 AND status = 'PENDING_ACTIVATION'`,
    [account.id, input.activatedAt],
  );
  if (activated.rowCount !== 1) {
    throw fundedError("FUNDED_ACTIVATION_CONFLICT", "Funded activation state changed");
  }
  await appendOutbox(
    transaction,
    plan.outboxMessageId,
    "FundedAccountActivated",
    account.id,
    {
      fundedAccountId: account.id,
      userId: account.user_id,
      sourceChallengeId: account.source_challenge_id,
      tradingAccountId: plan.tradingAccountId,
      instanceId: plan.instanceId,
      instanceNumber: 1,
      publicAccountId: account.public_account_id,
      mode,
      currentFundedSize: balance,
      activatedAt: input.activatedAt.toISOString(),
    },
    input.activatedAt,
  );
  const activeAccount = await loadFundedAccount(transaction, account.id, false);
  return Object.freeze({
    ...fundedResult(activeAccount),
    tradingAccountId: plan.tradingAccountId,
    instanceId: plan.instanceId,
    instanceNumber: 1,
    ruleSnapshot: plan.ruleSnapshot,
    ruleSnapshotVersion: 1,
  });
}

async function loadScalingProgress(
  transaction: DatabaseTransaction,
  fundedAccountId: string,
): Promise<ScalingProgressRow> {
  const result = await transaction.query<ScalingProgressRow>(
    `SELECT funded_account_id, current_scale_level, current_baseline, generation_number,
            paid_qualifying_payout_count, version
       FROM scaling_progress
      WHERE funded_account_id = $1
      FOR UPDATE`,
    [fundedAccountId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw fundedError("SCALING_PROGRESS_NOT_FOUND", "Scaling progress was not found");
  }
  return row;
}

async function loadCurrentGeneration(
  transaction: DatabaseTransaction,
  progress: ScalingProgressRow,
): Promise<ScalingGenerationRow> {
  const result = await transaction.query<ScalingGenerationRow>(
    `SELECT id, funded_account_id, scale_level, generation_number, baseline, ended_at
       FROM scaling_generations
      WHERE funded_account_id = $1
        AND scale_level = $2
        AND generation_number = $3
      FOR UPDATE`,
    [progress.funded_account_id, progress.current_scale_level, progress.generation_number],
  );
  const row = result.rows[0];
  if (
    row === undefined ||
    row.ended_at !== null ||
    !sameDecimal(row.baseline, progress.current_baseline)
  ) {
    throw fundedError(
      "SCALING_GENERATION_INTEGRITY_ERROR",
      "Current scaling generation is missing or incompatible",
    );
  }
  return row;
}

function reviewResult(
  reviewId: string,
  fundedAccountId: string,
  generationId: string,
  decision: ScalingReviewDecision,
  fromLevel: number,
  toLevel: number,
  fromSize: string,
  toSize: string,
  status: "ACTIVE" | "HELD" | "FAILED",
  generationNumber: number,
): ScalingReviewResult {
  return Object.freeze({
    reviewId,
    fundedAccountId,
    generationId,
    decision,
    fromLevel,
    toLevel,
    fromSize,
    toSize,
    status,
    generationNumber,
  });
}

async function findReviewReplay(
  transaction: DatabaseTransaction,
  reviewId: string,
): Promise<ScalingReviewReplayRow | undefined> {
  const result = await transaction.query<ScalingReviewReplayRow>(
    `SELECT id, funded_account_id, generation_id, from_level, from_size, proposed_level,
            proposed_size, decision, admin_id, reason, risk_snapshot
       FROM scaling_reviews
      WHERE id = $1`,
    [reviewId],
  );
  return result.rows[0];
}

function jsonEqual(left: JsonObject, right: JsonObject): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

async function submitScalingReviewInTransaction(
  transaction: DatabaseTransaction,
  input: SubmitScalingReviewPersistenceInput,
): Promise<ScalingReviewResult> {
  const account = await lockLifecycleAuthority(transaction, input.fundedAccountId);
  const activeInstance = await loadActiveInstance(transaction, account);
  // Scaling is a benefit of the active instance's risk outcome, under its account lock (C3).
  if (activeInstance !== undefined)
    await assertAccountRiskSettled(transaction, activeInstance.trading_account_id);
  if (account.mode !== "SCALING") {
    throw fundedError("SCALING_MODE_REQUIRED", "Scaling review requires SCALING mode");
  }
  const progress = await loadScalingProgress(transaction, account.id);
  const generation = await loadCurrentGeneration(transaction, progress);
  if (generation.id !== input.expectedGenerationId) {
    throw fundedError(
      "SCALING_GENERATION_CONFLICT",
      "Scaling review generation differs from current authoritative progress",
    );
  }
  if (!sameDecimal(account.current_funded_size, progress.current_baseline)) {
    throw fundedError(
      "SCALING_SIZE_INTEGRITY_ERROR",
      "Funded current size differs from the approved scaling baseline",
    );
  }
  if (activeInstance === undefined || activeInstance.trading_status !== "ACTIVE") {
    throw fundedError(
      "FUNDED_ACTIVE_INSTANCE_INTEGRITY_ERROR",
      "Scaling review requires one current ACTIVE Funded instance",
    );
  }
  const admin = await transaction.query<Record<string, unknown>>(
    `SELECT id
       FROM admin_identities
      WHERE id = $1 AND role = 'SUPER_ADMIN' AND status = 'ACTIVE'`,
    [input.adminId],
  );
  if (admin.rows[0] === undefined) {
    throw fundedError("SCALING_ADMIN_NOT_AUTHORIZED", "Active SUPER_ADMIN identity was not found");
  }

  const plan = input.plan({
    accountStatus: account.status,
    currentLevel: progress.current_scale_level,
    currentSize: account.current_funded_size,
    currentBaseline: progress.current_baseline,
    generationNumber: progress.generation_number,
    paidQualifyingPayoutCount: progress.paid_qualifying_payout_count,
  });
  if (plan.transition.decision !== input.decision) {
    throw fundedError("SCALING_REVIEW_PLAN_INVALID", "Scaling review plan decision differs");
  }
  const replay = await findReviewReplay(transaction, plan.reviewId);
  if (replay !== undefined) {
    if (
      replay.funded_account_id !== account.id ||
      replay.generation_id !== generation.id ||
      replay.decision !== input.decision ||
      replay.admin_id !== input.adminId ||
      replay.reason !== input.reason ||
      !jsonEqual(replay.risk_snapshot, input.riskSnapshot)
    ) {
      throw fundedError("SCALING_REVIEW_REPLAY_CONFLICT", "Scaling review replay is incompatible");
    }
    return reviewResult(
      replay.id,
      replay.funded_account_id,
      replay.generation_id,
      replay.decision,
      replay.from_level,
      progress.current_scale_level,
      replay.from_size,
      account.current_funded_size,
      account.status as "ACTIVE" | "HELD" | "FAILED",
      progress.generation_number,
    );
  }

  const transition = plan.transition;
  await transaction.query(
    `INSERT INTO scaling_reviews
       (id, funded_account_id, generation_id, from_level, from_size, proposed_level,
        proposed_size, decision, admin_id, reason, risk_snapshot, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12)`,
    [
      plan.reviewId,
      account.id,
      generation.id,
      progress.current_scale_level,
      account.current_funded_size,
      transition.proposedLevel,
      transition.proposedSize,
      input.decision,
      input.adminId,
      input.reason,
      JSON.stringify(input.riskSnapshot),
      input.decidedAt,
    ],
  );

  let resultingGenerationId = generation.id;
  if (input.decision === "HOLD") {
    const held = await transaction.query(
      `UPDATE funded_accounts
          SET status = 'HELD', updated_at = $2, version = version + 1
        WHERE id = $1 AND status = 'SCALING_REVIEW'`,
      [account.id, input.decidedAt],
    );
    if (held.rowCount !== 1) {
      throw fundedError("SCALING_REVIEW_CONFLICT", "Scaling HOLD state changed");
    }
  } else if (input.decision === "APPROVE") {
    await endGeneration(transaction, generation.id, "APPROVE", input.decidedAt);
    await insertGenerationAndCycle(
      transaction,
      account.id,
      plan.nextGenerationId,
      plan.nextCycleId,
      transition.nextLevel,
      transition.nextGenerationNumber,
      transition.nextBaseline,
      input.decidedAt,
    );
    resultingGenerationId = plan.nextGenerationId;
    const progressUpdate = await transaction.query(
      `UPDATE scaling_progress
          SET current_scale_level = $2,
              current_baseline = $3,
              generation_number = 1,
              paid_qualifying_payout_count = 0,
              updated_at = $4,
              version = version + 1
        WHERE funded_account_id = $1
          AND current_scale_level = $5
          AND generation_number = $6
          AND paid_qualifying_payout_count = 2`,
      [
        account.id,
        transition.nextLevel,
        transition.nextBaseline,
        input.decidedAt,
        progress.current_scale_level,
        progress.generation_number,
      ],
    );
    const accountUpdate = await transaction.query(
      `UPDATE funded_accounts
          SET current_funded_size = $2,
              status = 'ACTIVE',
              updated_at = $3,
              version = version + 1
        WHERE id = $1 AND status IN ('SCALING_REVIEW', 'HELD')`,
      [account.id, transition.nextSize, input.decidedAt],
    );
    // Scaling changes commercial size and generation targets, never the original
    // funded risk principal. Validate the permanent floor under the held account lock.
    const drawdown = await transaction.query(
      `SELECT trading_account_id FROM drawdown_states
        WHERE trading_account_id = $1 AND drawdown_type = 'STATIC'
          AND highest_balance IS NULL AND reference_balance = $2
          AND current_floor = $3 AND rule_percent = $4`,
      [
        activeInstance.trading_account_id,
        account.original_funded_size,
        fundedStaticFloor(account.original_funded_size),
        FUNDED_STATIC_DRAWDOWN_PCT,
      ],
    );
    if (progressUpdate.rowCount !== 1 || accountUpdate.rowCount !== 1 || drawdown.rowCount !== 1) {
      throw fundedError("SCALING_REVIEW_CONFLICT", "Scaling APPROVE state changed");
    }
  } else if (input.decision === "REJECT_CONTINUE") {
    await endGeneration(transaction, generation.id, "REJECT_CONTINUE", input.decidedAt);
    await insertGenerationAndCycle(
      transaction,
      account.id,
      plan.nextGenerationId,
      plan.nextCycleId,
      transition.nextLevel,
      transition.nextGenerationNumber,
      transition.nextBaseline,
      input.decidedAt,
    );
    resultingGenerationId = plan.nextGenerationId;
    const progressUpdate = await transaction.query(
      `UPDATE scaling_progress
          SET generation_number = $2,
              paid_qualifying_payout_count = 0,
              updated_at = $3,
              version = version + 1
        WHERE funded_account_id = $1
          AND current_scale_level = $4
          AND generation_number = $5
          AND paid_qualifying_payout_count = 2`,
      [
        account.id,
        transition.nextGenerationNumber,
        input.decidedAt,
        progress.current_scale_level,
        progress.generation_number,
      ],
    );
    const accountUpdate = await transaction.query(
      `UPDATE funded_accounts
          SET status = 'ACTIVE', updated_at = $2, version = version + 1
        WHERE id = $1 AND status IN ('SCALING_REVIEW', 'HELD')`,
      [account.id, input.decidedAt],
    );
    if (progressUpdate.rowCount !== 1 || accountUpdate.rowCount !== 1) {
      throw fundedError("SCALING_REVIEW_CONFLICT", "REJECT_CONTINUE state changed");
    }
  } else {
    const accountUpdate = await transaction.query(
      `UPDATE funded_accounts
          SET status = 'FAILED', failed_at = $2, updated_at = $2, version = version + 1
        WHERE id = $1 AND status IN ('SCALING_REVIEW', 'HELD')`,
      [account.id, input.decidedAt],
    );
    const instanceUpdate = await transaction.query(
      `UPDATE funded_account_instances
          SET status = 'FAILED', ended_at = $2
        WHERE id = $1 AND status = 'ACTIVE'`,
      [activeInstance.instance_id, input.decidedAt],
    );
    const tradingUpdate = await transaction.query(
      `UPDATE trading_accounts
          SET status = 'FAILED', closed_at = $2, updated_at = $2, version = version + 1
        WHERE id = $1 AND status = 'ACTIVE' AND purpose = 'FUNDED'`,
      [activeInstance.trading_account_id, input.decidedAt],
    );
    if (
      accountUpdate.rowCount !== 1 ||
      instanceUpdate.rowCount !== 1 ||
      tradingUpdate.rowCount !== 1
    ) {
      throw fundedError("SCALING_REVIEW_CONFLICT", "REJECT_BREACH state changed");
    }
  }

  const eventType =
    input.decision === "APPROVE"
      ? "ScalingAdvanced"
      : input.decision === "HOLD"
        ? "ScalingReviewHeld"
        : input.decision === "REJECT_CONTINUE"
          ? "ScalingContinued"
          : "FundedFailed";
  await appendOutbox(
    transaction,
    plan.outboxMessageId,
    eventType,
    account.id,
    {
      fundedAccountId: account.id,
      tradingAccountId: activeInstance.trading_account_id,
      reviewId: plan.reviewId,
      generationId: resultingGenerationId,
      previousGenerationId: generation.id,
      decision: input.decision,
      fromLevel: progress.current_scale_level,
      toLevel: transition.nextLevel,
      fromSize: account.current_funded_size,
      toSize: transition.nextSize,
      fromBaseline: progress.current_baseline,
      toBaseline: transition.nextBaseline,
      generationNumber: transition.nextGenerationNumber,
      decidedAt: input.decidedAt.toISOString(),
    },
    input.decidedAt,
  );

  return reviewResult(
    plan.reviewId,
    account.id,
    resultingGenerationId,
    input.decision,
    progress.current_scale_level,
    transition.nextLevel,
    account.current_funded_size,
    transition.nextSize,
    transition.nextAccountStatus,
    transition.nextGenerationNumber,
  );
}

async function endGeneration(
  transaction: DatabaseTransaction,
  generationId: string,
  reason: string,
  endedAt: Date,
): Promise<void> {
  const result = await transaction.query(
    `UPDATE scaling_generations
        SET ended_at = $2, end_reason = $3
      WHERE id = $1 AND ended_at IS NULL`,
    [generationId, endedAt, reason],
  );
  if (result.rowCount !== 1) {
    throw fundedError("SCALING_GENERATION_CONFLICT", "Current scaling generation already ended");
  }
}

async function insertGenerationAndCycle(
  transaction: DatabaseTransaction,
  fundedAccountId: string,
  generationId: string,
  cycleId: string,
  level: number,
  generationNumber: number,
  baseline: string,
  createdAt: Date,
): Promise<void> {
  const cycle = reviewCycleForBaseline(baseline);
  await transaction.query(
    `INSERT INTO scaling_generations
       (id, funded_account_id, scale_level, generation_number, baseline, started_at,
        ended_at, end_reason)
     VALUES ($1, $2, $3, $4, $5, $6, NULL, NULL)`,
    [generationId, fundedAccountId, level, generationNumber, baseline, createdAt],
  );
  await transaction.query(
    `INSERT INTO scaling_cycles
       (id, scaling_generation_id, cycle_number, baseline, target_profit_pct,
        target_profit_amount, target_equity, status, reached_at, settled_at,
        qualifying_gross_amount, created_at)
     VALUES ($1, $2, 1, $3, $4, $5, $6, 'ACTIVE', NULL, NULL, NULL, $7)`,
    [
      cycleId,
      generationId,
      cycle.baseline,
      cycle.targetProfitPct,
      cycle.targetProfitAmount,
      cycle.targetEquity,
      createdAt,
    ],
  );
}

export class DrizzleFundedPersistence
  implements FundedPersistencePort, TransactionBoundFundedActivationPersistencePort
{
  constructor(private readonly database: DatabaseClient) {}

  async createFundedAccount(
    input: CreateFundedAccountPersistenceInput,
  ): Promise<FundedAccountResult> {
    const owner = await this.database.query<{ user_id: string } & Record<string, unknown>>(
      "SELECT user_id FROM challenges WHERE id = $1",
      [input.sourceChallengeId],
    );
    const userId = owner.rows[0]?.user_id;
    if (userId === undefined) {
      throw fundedError("FUNDED_SOURCE_CHALLENGE_NOT_FOUND", "Source Challenge was not found");
    }
    return withTransaction(this.database.pool, (transaction) =>
      createFundedAccountInTransaction(transaction, input, userId),
    );
  }

  selectMode(input: SelectFundedModePersistenceInput): Promise<FundedAccountResult> {
    return withTransaction(this.database.pool, (transaction) =>
      selectModeInTransaction(transaction, input),
    );
  }

  async activateFundedAccount(
    input: ActivateFundedAccountPersistenceInput,
  ): Promise<FundedActivationResult> {
    // Discovery changes happen before plan generation or writes. Retry the whole
    // transaction so concurrent initial activation still returns its committed replay.
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await withTransaction(this.database.pool, (transaction) =>
          activateFundedAccountInTransaction(transaction, input),
        );
      } catch (error: unknown) {
        if (!(error instanceof FundedAuthorityChangedError) || attempt >= 3) throw error;
      }
    }
  }

  activateFundedAccountInTransaction(
    transaction: FundedActivationTransaction,
    input: ActivateFundedAccountPersistenceInput,
  ): Promise<FundedActivationResult> {
    return activateFundedAccountInTransaction(
      databaseTransactionForFundedActivation(transaction),
      input,
    );
  }

  submitScalingReview(input: SubmitScalingReviewPersistenceInput): Promise<ScalingReviewResult> {
    return withTransaction(this.database.pool, (transaction) =>
      submitScalingReviewInTransaction(transaction, input),
    );
  }
}
