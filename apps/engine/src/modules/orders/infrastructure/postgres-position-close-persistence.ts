import { createHash, randomUUID } from "node:crypto";
import {
  assertAccountDayWrite,
  gateLifecycleForCommand,
  readInstrumentSchedule,
  recordQualifyingAccountActivity,
  instrumentSessionStatus,
  beginAccountTerminalReduction,
  setBalanceMutationSource,
  withSettlementTransaction as withTransaction,
  type DatabaseClient,
  type DatabaseTransaction,
  type QueryResultRow,
} from "@propfirm/database";
import { challengeFloorBreach } from "@propfirm/shared/challenge-outcome";
import { decimalFromString, decimalToString } from "@propfirm/shared/decimal";
import type { DrizzleChallengeSettledExecutionMetrics } from "../../challenge-rules/infrastructure/drizzle-settled-execution-metrics.js";
import type { ChallengeRiskBreachEvidence } from "../../risk/application/index.js";
import {
  CHALLENGE_DAILY_LOSS_RULE_ID,
  CHALLENGE_MAX_DRAWDOWN_RULE_ID,
  type ChallengeBreachEvaluation,
} from "../../risk/domain/index.js";
import { claimChallengeTerminalBreachInTransaction } from "../../risk/infrastructure/index.js";

interface AccountRow extends QueryResultRow {
  readonly status: string;
  readonly purpose: string;
  readonly balance: string;
  readonly realized_pnl_snapshot: string;
  readonly rule_snapshot_version: number;
}

interface PositionRow extends QueryResultRow {
  readonly id: string;
  readonly trading_account_id: string;
  readonly symbol: string;
  readonly side: "BUY" | "SELL";
  readonly initial_volume: string;
  readonly open_volume: string;
  readonly entry_price: string;
  readonly stop_loss: string | null;
  readonly take_profit: string | null;
  readonly opened_at: Date;
  readonly status: "OPEN" | "CLOSING" | "CLOSED";
  readonly version: string;
}

interface IdempotencyRow extends QueryResultRow {
  readonly request_fingerprint: string;
  readonly status: string;
  readonly response_snapshot: Record<string, unknown> | null;
}

interface OpeningRow extends QueryResultRow {
  readonly commission: string;
  readonly required_margin: string;
}

interface DailyRow extends QueryResultRow {
  readonly broker_trading_day: string;
  readonly reference_balance: string;
  readonly reference_equity: string;
  readonly daily_reference: string;
  readonly daily_floor: string;
  readonly rule_snapshot_version: number;
}

type PositionCloseReason =
  | "MANUAL"
  | "STOP_LOSS"
  | "TAKE_PROFIT"
  | "NEWS_WINDOW"
  | "BREACH_LIQUIDATION"
  | "FRIDAY_SESSION_CLOSE"
  | "COMPETITION_END"
  | "SUBSCRIPTION_EXPIRY"
  | "EVALUATION_QUALIFICATION"
  | "ACCOUNT_TERMINATION";

const LIFECYCLE_REASONS: ReadonlySet<string> = new Set([
  "SUBSCRIPTION_EXPIRY",
  "EVALUATION_QUALIFICATION",
  "ACCOUNT_TERMINATION",
]);

interface LiquidationFenceRow extends QueryResultRow {
  readonly intent_id: string;
  readonly cause: string;
  readonly state: string;
  readonly lease_token: string | null;
  readonly lease_live: boolean | null;
  readonly attempt_id: string;
  readonly outcome: string;
  readonly position_id: string;
  readonly position_version: string;
  readonly requested_volume: string;
}

export interface PositionCloseInput {
  readonly validateQuote?: () => void;
  readonly quoteValidUntil?: Date;
  readonly accountId: string;
  readonly positionId: string;
  readonly clientCommandId: string;
  readonly executionId: string;
  readonly volume: string;
  readonly grossRealizedPnl: string;
  readonly expectedPositionVersion: bigint;
  readonly expectedOpenVolume: string;
  readonly rawProviderBid: string;
  readonly rawProviderAsk: string;
  readonly effectiveBid: string;
  readonly effectiveAsk: string;
  readonly spreadMarkupPoints: string;
  readonly slippagePoints: string;
  readonly baseExecutionPrice: string;
  readonly executionPrice: string;
  readonly closingCommission: string;
  readonly provider: string;
  readonly providerTimestamp: Date;
  readonly executedAt: Date;
  readonly reason?: PositionCloseReason;
  /** Required for, and only for, the three lifecycle liquidation reasons (P4D 4.7). */
  readonly lifecycleFence?: {
    readonly intentId: string;
    readonly leaseToken: string;
    readonly attemptId: string;
  };
}

export interface PositionCloseResult {
  readonly executionId: string;
  readonly positionId: string;
  readonly closedVolume: string;
  readonly remainingVolume: string;
  readonly positionVersion: bigint;
  readonly balance: string;
  readonly realizedPnl: string;
  readonly netRealizedPnl: string;
  readonly openingRequiredMargin: string;
  readonly dailyRiskState: {
    readonly brokerTradingDay: string;
    readonly referenceBalance: string;
    readonly referenceEquity: string;
    readonly dailyReference: string;
    readonly dailyFloor: string;
    readonly ruleSnapshotVersion: number;
  } | null;
  /**
   * FI-02 / D-61: set when this settlement left the CHALLENGE account flat at or below a drawdown
   * floor and the terminal breach was claimed inside the same transaction (breach wins). The
   * caller reconciles hot state to BREACH_PROCESSING at `accountVersion`.
   */
  readonly terminalBreach?: {
    readonly riskBreachId: string;
    readonly accountVersion: string;
    readonly claimed: boolean;
  } | null;
  readonly replayed: boolean;
}

export interface PositionClosePersistenceErrorOptions extends ErrorOptions {
  /** Durable settlement evidence violates an invariant; retrying the same close cannot succeed. */
  readonly invariant?: boolean;
}

export class PositionClosePersistenceError extends Error {
  readonly invariant: boolean;

  constructor(
    readonly code:
      | "POSITION_NOT_FOUND"
      | "POSITION_NOT_OPEN"
      | "INVALID_CLOSE"
      | "IDEMPOTENCY_KEY_CONFLICT"
      | "ACCOUNT_NOT_ACTIVE"
      | "LIFECYCLE_AUTHORITY_LOST"
      | "FEED_UNAVAILABLE"
      | "PERSISTENCE_FAILURE",
    message: string,
    options?: PositionClosePersistenceErrorOptions,
  ) {
    super(message, options);
    this.name = "PositionClosePersistenceError";
    this.invariant = options?.invariant === true;
  }
}

const SCOPE = "TRADING_POSITION_CLOSE";

interface TrailingFloorRow extends QueryResultRow {
  readonly highest_balance: string;
  readonly current_floor: string;
}

/**
 * FI-02 / D-04 / D-61 (B): a close that leaves the CHALLENGE account flat (equity is exactly the
 * settled balance) at or below the daily or trailing floor claims the terminal breach in the same
 * transaction, using the one shared floor rule and the one transaction-bound claim primitive.
 * Breach wins: the qualification trigger of this settlement can then never find an ACTIVE account.
 *
 * Floors are the stored 8-dp values read after the settled-metrics step (D-65). The claim is
 * additive to the Engine's post-commit evaluation and idempotent with it (same breach key, a later
 * claim returns the existing row). A refused claim (lifecycle not claimable) is rolled back to a
 * savepoint so it can never poison the settlement; the post-commit path then behaves as before.
 */
async function claimFlatFloorBreachInTransaction(
  transaction: DatabaseTransaction,
  input: {
    readonly accountId: string;
    readonly balance: string;
    readonly ruleSnapshotVersion: number;
    readonly daily: DailyRow;
    readonly executedAt: Date;
    readonly providerTimestamp: Date;
  },
): Promise<NonNullable<PositionCloseResult["terminalBreach"]> | null> {
  const exposure = await transaction.query<{ open_positions: string } & QueryResultRow>(
    `SELECT COUNT(*)::text AS open_positions FROM positions
      WHERE trading_account_id=$1 AND (status<>'CLOSED' OR open_volume<>0)`,
    [input.accountId],
  );
  if (exposure.rows[0]?.open_positions !== "0") return null;
  const drawdown = await transaction.query<TrailingFloorRow>(
    `SELECT highest_balance,current_floor FROM drawdown_states
      WHERE trading_account_id=$1 AND drawdown_type='TRAILING_BALANCE'`,
    [input.accountId],
  );
  const trailing = drawdown.rows[0];
  // Without a durable trailing floor nothing can be decided here; the live path fails closed.
  if (trailing === undefined) return null;
  const floors = challengeFloorBreach({
    equity: input.balance,
    dailyFloor: input.daily.daily_floor,
    trailingFloor: trailing.current_floor,
  });
  if (!floors.breached) return null;
  const evaluation: ChallengeBreachEvaluation =
    floors.dailyBreached && floors.trailingBreached
      ? {
          type: "MULTIPLE",
          triggeredRuleIds: [CHALLENGE_DAILY_LOSS_RULE_ID, CHALLENGE_MAX_DRAWDOWN_RULE_ID],
        }
      : floors.dailyBreached
        ? { type: "DAILY_LOSS", triggeredRuleIds: [CHALLENGE_DAILY_LOSS_RULE_ID] }
        : { type: "MAX_DRAWDOWN", triggeredRuleIds: [CHALLENGE_MAX_DRAWDOWN_RULE_ID] };
  const evidence: ChallengeRiskBreachEvidence = {
    triggeredRuleIds: evaluation.triggeredRuleIds,
    ruleSnapshotVersion: input.ruleSnapshotVersion,
    brokerTradingDay: input.daily.broker_trading_day,
    observedBalance: input.balance,
    observedEquity: input.balance,
    daily: {
      dailyReference: input.daily.daily_reference,
      dailyFloor: input.daily.daily_floor,
    },
    drawdown: {
      highestBalance: trailing.highest_balance,
      trailingFloor: trailing.current_floor,
    },
    evaluationTimestamp: input.executedAt.toISOString(),
    quoteTimestamp: input.providerTimestamp.toISOString(),
  };
  const versionOf = async (): Promise<string> =>
    (
      await transaction.query<{ version: string } & QueryResultRow>(
        "SELECT version::text AS version FROM trading_accounts WHERE id=$1",
        [input.accountId],
      )
    ).rows[0]!.version;

  await transaction.query("SAVEPOINT flat_floor_breach_claim", []);
  try {
    const claim = await claimChallengeTerminalBreachInTransaction(transaction, {
      kind: "RISK_FLOOR",
      riskBreachId: randomUUID(),
      tradingAccountId: input.accountId,
      lifecycleVersion: BigInt(await versionOf()),
      evaluation,
      evidence,
      detectedAt: input.executedAt,
    });
    await transaction.query("RELEASE SAVEPOINT flat_floor_breach_claim", []);
    return {
      riskBreachId: claim.breach.riskBreachId,
      accountVersion: await versionOf(),
      claimed: claim.claimed,
    };
  } catch (error: unknown) {
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    if (code !== "CHALLENGE_RISK_NOT_ELIGIBLE") throw error;
    await transaction.query("ROLLBACK TO SAVEPOINT flat_floor_breach_claim", []);
    return null;
  }
}

function money(value: string): string {
  const parsed = decimalFromString(value);
  if (!parsed.isFinite()) throw new Error("Invalid settlement amount");
  return parsed.toDecimalPlaces(8).toFixed(8);
}

function replay(row: IdempotencyRow): PositionCloseResult {
  if (row.status !== "COMPLETED" || row.response_snapshot === null) {
    throw new PositionClosePersistenceError("PERSISTENCE_FAILURE", "Incomplete close replay", {
      invariant: true,
    });
  }
  const result = row.response_snapshot as unknown as Omit<
    PositionCloseResult,
    "positionVersion"
  > & {
    positionVersion: string;
  };
  return { ...result, positionVersion: BigInt(result.positionVersion), replayed: true };
}

export class PostgresPositionClosePersistence {
  constructor(
    private readonly database: DatabaseClient,
    private readonly challengeMetrics: DrizzleChallengeSettledExecutionMetrics,
  ) {}

  async findReplay(
    accountId: string,
    clientCommandId: string,
    positionId: string,
    volume: string,
    reason: PositionCloseReason = "MANUAL",
  ): Promise<PositionCloseResult | undefined> {
    const selected = await this.database.query<IdempotencyRow>(
      `SELECT request_fingerprint,status,response_snapshot FROM idempotency_records
        WHERE scope=$1 AND idempotency_key=$2`,
      [SCOPE, `${accountId}:${clientCommandId}`],
    );
    const row = selected.rows[0];
    if (row === undefined) return undefined;
    const expected = createHash("sha256")
      .update(JSON.stringify({ accountId, positionId, volume, reason }))
      .digest("hex");
    if (row.request_fingerprint !== expected) {
      throw new PositionClosePersistenceError(
        "IDEMPOTENCY_KEY_CONFLICT",
        "Close command conflicts with its previous use",
      );
    }
    return replay(row);
  }

  async close(input: PositionCloseInput): Promise<PositionCloseResult> {
    const reason = input.reason ?? "MANUAL";
    const fingerprint = createHash("sha256")
      .update(
        JSON.stringify({
          accountId: input.accountId,
          positionId: input.positionId,
          volume: input.volume,
          reason,
        }),
      )
      .digest("hex");
    const key = `${input.accountId}:${input.clientCommandId}`;
    try {
      return await withTransaction(this.database.pool, async (transaction) => {
        const accountResult = await transaction.query<AccountRow>(
          `SELECT status,purpose,balance,realized_pnl_snapshot,rule_snapshot_version
             FROM trading_accounts WHERE id=$1 FOR UPDATE`,
          [input.accountId],
        );
        const account = accountResult.rows[0];
        if (account === undefined) {
          throw new PositionClosePersistenceError("POSITION_NOT_FOUND", "Account was not found");
        }
        const previous = await transaction.query<IdempotencyRow>(
          `SELECT request_fingerprint,status,response_snapshot FROM idempotency_records
            WHERE scope=$1 AND idempotency_key=$2 FOR UPDATE`,
          [SCOPE, key],
        );
        if (previous.rows[0] !== undefined) {
          if (previous.rows[0].request_fingerprint !== fingerprint) {
            throw new PositionClosePersistenceError(
              "IDEMPOTENCY_KEY_CONFLICT",
              "Close command conflicts with its previous use",
            );
          }
          return replay(previous.rows[0]);
        }
        const systemLiquidation =
          reason === "FRIDAY_SESSION_CLOSE" ||
          reason === "NEWS_WINDOW" ||
          reason === "BREACH_LIQUIDATION" ||
          reason === "COMPETITION_END";
        const lifecycleLiquidation = LIFECYCLE_REASONS.has(reason);
        let restrictedFriday = false;
        if (reason === "FRIDAY_SESSION_CLOSE") {
          const reduction = await transaction.query<{ restricted: boolean } & QueryResultRow>(
            "SELECT public.begin_friday_close_reduction($1,$2,$3,$4) AS restricted",
            [input.accountId, input.positionId, input.clientCommandId, input.executedAt],
          );
          restrictedFriday = reduction.rows[0]!.restricted;
        } else if (reason === "BREACH_LIQUIDATION" && account.status === "BREACH_PROCESSING")
          await beginAccountTerminalReduction(transaction, input.accountId, input.executedAt);
        else await assertAccountDayWrite(transaction, input.accountId, input.executedAt);
        if (
          account.status !== "ACTIVE" &&
          !(systemLiquidation && account.status === "BREACH_PROCESSING") &&
          // DEV-1: the challenge settled-metrics step refuses a non-ACTIVE challenge account, so a
          // LOCKED challenge account is refused up front (nothing written, duty preserved).
          !(lifecycleLiquidation && account.status === "LOCKED" && account.purpose !== "CHALLENGE")
        ) {
          throw new PositionClosePersistenceError("ACCOUNT_NOT_ACTIVE", "Account is not active");
        }
        // A close is a reduction and is never refused by the lifecycle: the CLOSE gate only
        // applies a due terminalization or expiry materialization in this transaction.
        const gate = await gateLifecycleForCommand(transaction, input.accountId, "CLOSE");
        if (lifecycleLiquidation) {
          // P4D 4.7: settlement fence. Locks the intent and attempt rows, which serializes
          // against the lease owner's own renew/release (they first need the account lock).
          const fence = input.lifecycleFence;
          if (fence === undefined) {
            throw new PositionClosePersistenceError(
              "PERSISTENCE_FAILURE",
              "Lifecycle close is missing its settlement fence",
              { invariant: true },
            );
          }
          const fenced = await transaction.query<LiquidationFenceRow>(
            `SELECT i.id AS intent_id, i.cause, i.state, i.lease_token::text AS lease_token,
                    (i.lease_until > public.prop_venturas_risk_now()) AS lease_live,
                    a.id AS attempt_id, a.outcome, a.position_id::text AS position_id,
                    a.position_version::text AS position_version,
                    a.requested_volume::text AS requested_volume
               FROM account_liquidation_attempts a
               JOIN account_liquidation_intents i ON i.id = a.intent_id
              WHERE a.close_command_id = $1 AND i.trading_account_id = $2
              FOR UPDATE OF i, a`,
            [input.clientCommandId, input.accountId],
          );
          const row = fenced.rows[0];
          if (
            fenced.rows.length !== 1 ||
            row === undefined ||
            row.cause !== reason ||
            row.state !== "CLOSING" ||
            row.lease_token !== fence.leaseToken ||
            row.lease_live !== true ||
            row.intent_id !== fence.intentId ||
            row.attempt_id !== fence.attemptId ||
            row.outcome !== "PENDING" ||
            row.position_id !== input.positionId ||
            BigInt(row.position_version) !== input.expectedPositionVersion ||
            !decimalFromString(row.requested_volume).equals(input.volume)
          ) {
            throw new PositionClosePersistenceError(
              "LIFECYCLE_AUTHORITY_LOST",
              "Lifecycle liquidation authority is no longer held for this close",
            );
          }
        }
        const selected = await transaction.query<PositionRow>(
          `SELECT id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,
                  stop_loss,take_profit,opened_at,status,version
             FROM positions WHERE id=$1 FOR UPDATE`,
          [input.positionId],
        );
        const position = selected.rows[0];
        if (position === undefined || position.trading_account_id !== input.accountId) {
          throw new PositionClosePersistenceError("POSITION_NOT_FOUND", "Position was not found");
        }
        if (
          position.status !== "OPEN" ||
          BigInt(position.version) !== input.expectedPositionVersion ||
          !decimalFromString(position.open_volume).equals(input.expectedOpenVolume)
        ) {
          throw new PositionClosePersistenceError(
            "POSITION_NOT_OPEN",
            "Position changed before settlement",
          );
        }
        if (reason === "FRIDAY_SESSION_CLOSE") {
          await transaction.query("SELECT pg_advisory_xact_lock_shared(hashtext($1))", [
            "session:" + position.symbol,
          ]);
          const schedule = await readInstrumentSchedule(transaction, position.symbol, true);
          const now = (
            await transaction.query<{ at: Date } & QueryResultRow>(
              "SELECT public.prop_venturas_risk_now() AS at",
              [],
            )
          ).rows[0]!.at;
          const intent = await transaction.query(
            `SELECT i.id FROM friday_close_intents i JOIN friday_close_attempts a ON a.intent_id=i.id WHERE a.command_id=$1 AND i.trading_account_id=$2 AND i.position_id=$3 AND a.volume=$4 AND i.mandatory_close_at<=$5`,
            [input.clientCommandId, input.accountId, input.positionId, input.volume, now],
          );
          const currentSession = instrumentSessionStatus(schedule, now);
          if (!intent.rowCount || !currentSession.executable)
            throw new PositionClosePersistenceError(
              "FEED_UNAVAILABLE",
              "Friday close is not executable in an authoritative session",
            );
        }
        if (lifecycleLiquidation) {
          // Spec C: revalidate the executable session at execution commit (as the Friday close).
          await transaction.query("SELECT pg_advisory_xact_lock_shared(hashtext($1))", [
            "session:" + position.symbol,
          ]);
          const schedule = await readInstrumentSchedule(transaction, position.symbol, true);
          const now = (
            await transaction.query<{ at: Date } & QueryResultRow>(
              "SELECT public.prop_venturas_risk_now() AS at",
              [],
            )
          ).rows[0]!.at;
          if (!instrumentSessionStatus(schedule, now).executable)
            throw new PositionClosePersistenceError(
              "FEED_UNAVAILABLE",
              "Lifecycle close requires an executable market session",
            );
        }
        if (reason === "NEWS_WINDOW" && account.purpose === "FUNDED") {
          await transaction.query("SELECT pg_advisory_xact_lock_shared(hashtext($1))", [
            "session:" + position.symbol,
          ]);
          const schedule = await readInstrumentSchedule(transaction, position.symbol, true);
          const at = (
            await transaction.query<{ at: Date } & QueryResultRow>(
              "SELECT public.prop_venturas_risk_now() AS at",
              [],
            )
          ).rows[0]!.at;
          const intent = await transaction.query(
            `SELECT i.id FROM funded_news_intents i JOIN funded_news_restrictions n ON n.id=i.restriction_id JOIN funded_news_attempts a ON a.intent_id=i.id
            WHERE a.command_id=$1 AND n.trading_account_id=$2 AND i.position_id=$3 AND a.volume=$4 AND n.state='LOCKED'`,
            [input.clientCommandId, input.accountId, input.positionId, input.volume],
          );
          if (!intent.rowCount || !instrumentSessionStatus(schedule, at).executable)
            throw new PositionClosePersistenceError(
              "FEED_UNAVAILABLE",
              "News close requires durable intent and an executable market session",
            );
        }
        if (input.quoteValidUntil) {
          const at = (
            await transaction.query<{ at: Date } & QueryResultRow>(
              "SELECT public.prop_venturas_risk_now() AS at",
              [],
            )
          ).rows[0]!.at;
          if (!Number.isFinite(input.quoteValidUntil.getTime()) || at >= input.quoteValidUntil)
            throw new PositionClosePersistenceError(
              "FEED_UNAVAILABLE",
              "Quote expired while waiting for settlement",
            );
        }
        try {
          input.validateQuote?.();
        } catch {
          throw new PositionClosePersistenceError(
            "FEED_UNAVAILABLE",
            "Current provider quote is not executable",
          );
        }
        const closingVolume = decimalFromString(input.volume);
        if (!closingVolume.greaterThan(0) || closingVolume.greaterThan(position.open_volume)) {
          throw new PositionClosePersistenceError(
            "INVALID_CLOSE",
            "Close volume exceeds open position",
          );
        }
        const opening = await transaction.query<OpeningRow>(
          `SELECT commission,required_margin FROM trade_executions
            WHERE position_id=$1 AND trading_account_id=$2 AND execution_type='OPEN'`,
          [position.id, input.accountId],
        );
        if (opening.rows.length !== 1 || opening.rows[0] === undefined) {
          throw new PositionClosePersistenceError(
            "PERSISTENCE_FAILURE",
            "Opening execution evidence is missing",
            { invariant: true },
          );
        }
        const remaining = decimalFromString(position.open_volume).minus(closingVolume);
        const closingCommission = decimalFromString(input.closingCommission);
        const allocatedOpeningCommission = decimalFromString(opening.rows[0].commission)
          .times(closingVolume)
          .dividedBy(position.initial_volume);
        const net = money(
          decimalToString(
            decimalFromString(input.grossRealizedPnl)
              .minus(closingCommission)
              .minus(allocatedOpeningCommission),
          ),
        );
        const balance = money(decimalToString(decimalFromString(account.balance).plus(net)));
        const realizedPnl = money(
          decimalToString(decimalFromString(account.realized_pnl_snapshot).plus(net)),
        );
        const executionType =
          reason === "STOP_LOSS"
            ? "SL"
            : reason === "TAKE_PROFIT"
              ? "TP"
              : reason === "BREACH_LIQUIDATION"
                ? "LIQUIDATION"
                : remaining.equals(0)
                  ? "CLOSE"
                  : "PARTIAL_CLOSE";
        const slippageCategory =
          reason === "STOP_LOSS" ? "STOP_LOSS" : reason === "TAKE_PROFIT" ? "TAKE_PROFIT" : null;
        const updatedPosition = await transaction.query<PositionRow>(
          `UPDATE positions SET open_volume=$2,
              status=CASE WHEN $2::numeric=0 THEN 'CLOSED' ELSE 'OPEN' END,
              closed_at=CASE WHEN $2::numeric=0 THEN $3::timestamptz ELSE NULL END,
              version=version+1 WHERE id=$1 RETURNING id,trading_account_id,symbol,side,
              initial_volume,open_volume,entry_price,stop_loss,take_profit,opened_at,status,version`,
          [position.id, money(decimalToString(remaining)), input.executedAt],
        );
        const updated = updatedPosition.rows[0];
        if (updated === undefined) throw new Error("Position update returned no row");
        await setBalanceMutationSource(transaction, {
          tradingAccountId: input.accountId,
          sourceType: "TRADE_SETTLEMENT",
          sourceEventId: input.executionId,
        });
        await transaction.query(
          `UPDATE trading_accounts SET balance=$2,realized_pnl_snapshot=$3,
              equity_snapshot=equity_snapshot+$4::numeric,
              updated_at=$5,version=version+1 WHERE id=$1`,
          [input.accountId, balance, realizedPnl, net, input.executedAt],
        );
        await transaction.query(
          `INSERT INTO trade_executions
             (id,trading_account_id,position_id,execution_type,symbol,side,volume,
              raw_provider_bid,raw_provider_ask,effective_bid,effective_ask,spread_markup_points,
              slippage_category,slippage_points,base_execution_price,execution_price,commission,swap,
              gross_realized_pnl,net_realized_pnl,provider,provider_timestamp,executed_at,
              created_at,rule_snapshot_version,provider_reference,close_reason)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,0,
                   $18,$19,$20,$21,$22,$22,$23,$24,$25)`,
          [
            input.executionId,
            input.accountId,
            position.id,
            executionType,
            position.symbol,
            position.side === "BUY" ? "SELL" : "BUY",
            input.volume,
            input.rawProviderBid,
            input.rawProviderAsk,
            input.effectiveBid,
            input.effectiveAsk,
            input.spreadMarkupPoints,
            slippageCategory,
            input.slippagePoints,
            input.baseExecutionPrice,
            input.executionPrice,
            input.closingCommission,
            money(input.grossRealizedPnl),
            net,
            input.provider,
            input.providerTimestamp,
            input.executedAt,
            account.rule_snapshot_version,
            input.clientCommandId,
            reason,
          ],
        );
        // Terminal snapshots become settled authority after genuine execution.
        // They commit atomically with its accounting events below. Until flat,
        // keep exposure restricted for the next quote/recovery pass.
        if (
          account.purpose === "FUNDED" &&
          (account.status === "BREACH_PROCESSING" || lifecycleLiquidation)
        ) {
          await transaction.query(
            `UPDATE trading_accounts SET equity_snapshot=balance,
                    floating_pnl_snapshot=0,used_margin_snapshot=0
              WHERE id=$1 AND NOT EXISTS
                (SELECT 1 FROM positions WHERE trading_account_id=$1
                  AND (status IN ('OPEN','CLOSING') OR open_volume<>0))`,
            [input.accountId],
          );
        }
        const terminalChallengeLiquidation =
          account.purpose === "CHALLENGE" &&
          ((account.status === "BREACH_PROCESSING" && systemLiquidation) || restrictedFriday);
        if (account.purpose === "CHALLENGE" && !terminalChallengeLiquidation) {
          await this.challengeMetrics.applyInTransaction(transaction, input.executionId);
        }
        if (
          account.purpose === "FUNDED" &&
          account.status === "ACTIVE" &&
          remaining.equals(0) &&
          !lifecycleLiquidation
        ) {
          await transaction.query(
            `UPDATE funded_accounts funded
                SET last_closed_trade_at=$2,
                    inactivity_deadline_at=$2::timestamptz + INTERVAL '30 days',
                    updated_at=$2,version=version+1
               FROM funded_account_instances instance
              WHERE instance.funded_account_id=funded.id
                AND instance.trading_account_id=$1
                AND instance.status='ACTIVE'
                AND funded.mode='UNIVERSAL' AND funded.status='ACTIVE'
                AND NOT EXISTS (SELECT 1 FROM account_lifecycle_accounts mapped
                                 WHERE mapped.trading_account_id=instance.trading_account_id)`,
            [input.accountId, input.executedAt],
          );
        }
        // Rolling-lifecycle activity. The funded 30-day update above skips lifecycle-mapped accounts
        // (OI-10: one inactivity authority) and stays with its old owner for unmapped ones.
        // The classifier is the authority; this is a cheap pre-filter. The outcome never alters
        // the close: BLOCKED / DUPLICATE / NO_LIFECYCLE change nothing here.
        if (!systemLiquidation && !lifecycleLiquidation && gate.kind === "CLEAR") {
          await recordQualifyingAccountActivity(
            transaction,
            gate.lifecycle,
            {
              tradingAccountId: input.accountId,
              source: {
                type: "TRADE_EXECUTION",
                executionId: input.executionId,
                executionType,
                closeReason: reason,
                viaPendingOrder: false,
              },
              sourceVersion: 0n,
            },
            { coverage: gate.coverage },
          );
        }
        const sequenceResult = await transaction.query<{ next_sequence: string } & QueryResultRow>(
          `SELECT (COALESCE(MAX(sequence),0)+1)::text AS next_sequence
             FROM account_events WHERE trading_account_id=$1`,
          [input.accountId],
        );
        const sequence = sequenceResult.rows[0]?.next_sequence ?? "1";
        const eventPayload = {
          executionId: input.executionId,
          positionId: position.id,
          executionType,
          closeReason: reason,
          closedVolume: input.volume,
          remainingVolume: updated.open_volume,
          netRealizedPnl: net,
          balance,
          executedAt: input.executedAt.toISOString(),
        };
        await transaction.query(
          `INSERT INTO account_events
             (id,trading_account_id,sequence,event_type,payload,occurred_at,created_at)
           VALUES ($1,$2,$3,'PositionSettlementRecorded',$4::jsonb,$5,$5)`,
          [randomUUID(), input.accountId, sequence, JSON.stringify(eventPayload), input.executedAt],
        );
        await transaction.query(
          `INSERT INTO outbox_messages
             (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,
              published_at,attempt_count)
           VALUES ($1,'PositionSettlementRecorded','TradeExecution',$2,$3::jsonb,$4,$4,NULL,0)`,
          [randomUUID(), input.executionId, JSON.stringify(eventPayload), input.executedAt],
        );
        const daily =
          account.purpose === "CHALLENGE"
            ? (
                await transaction.query<DailyRow>(
                  `SELECT broker_trading_day::text AS broker_trading_day,reference_balance,
                      reference_equity,daily_reference,daily_floor,rule_snapshot_version
                 FROM daily_risk_states WHERE trading_account_id=$1
                   AND broker_trading_day=($2::timestamptz AT TIME ZONE 'UTC')::date`,
                  [input.accountId, input.executedAt],
                )
              ).rows[0]
            : undefined;
        if (
          account.purpose === "CHALLENGE" &&
          !terminalChallengeLiquidation &&
          daily === undefined
        ) {
          throw new PositionClosePersistenceError(
            "PERSISTENCE_FAILURE",
            "Settled daily risk state is missing",
            { invariant: true },
          );
        }
        // D-04 / D-61: breach wins. A flat close at or below a floor claims the terminal breach
        // here, atomically with the settlement and before any qualification can read the account.
        const terminalBreach =
          account.purpose === "CHALLENGE" &&
          !terminalChallengeLiquidation &&
          daily !== undefined &&
          remaining.equals(0)
            ? await claimFlatFloorBreachInTransaction(transaction, {
                accountId: input.accountId,
                balance,
                ruleSnapshotVersion: account.rule_snapshot_version,
                daily,
                executedAt: input.executedAt,
                providerTimestamp: input.providerTimestamp,
              })
            : null;
        const result: PositionCloseResult = {
          executionId: input.executionId,
          positionId: position.id,
          closedVolume: input.volume,
          remainingVolume: updated.open_volume,
          positionVersion: BigInt(updated.version),
          balance,
          realizedPnl,
          netRealizedPnl: net,
          openingRequiredMargin: opening.rows[0].required_margin,
          dailyRiskState:
            daily === undefined
              ? null
              : {
                  brokerTradingDay: daily.broker_trading_day,
                  referenceBalance: daily.reference_balance,
                  referenceEquity: daily.reference_equity,
                  dailyReference: daily.daily_reference,
                  dailyFloor: daily.daily_floor,
                  ruleSnapshotVersion: daily.rule_snapshot_version,
                },
          ...(terminalBreach === null ? {} : { terminalBreach }),
          replayed: false,
        };
        await transaction.query(
          `INSERT INTO idempotency_records
            (scope,idempotency_key,actor_type,actor_id,request_fingerprint,status,
             result_reference_type,result_reference_id,response_snapshot,created_at,updated_at)
           VALUES ($1,$2,'SYSTEM',$3,$4,'COMPLETED','TRADE_EXECUTION',$5,$6::jsonb,$7,$7)`,
          [
            SCOPE,
            key,
            input.accountId,
            fingerprint,
            input.executionId,
            JSON.stringify({ ...result, positionVersion: result.positionVersion.toString() }),
            input.executedAt,
          ],
        );
        return result;
      });
    } catch (error: unknown) {
      if (error instanceof PositionClosePersistenceError) throw error;
      throw new PositionClosePersistenceError(
        "PERSISTENCE_FAILURE",
        "Unable to settle position close",
        { cause: error },
      );
    }
  }
}
