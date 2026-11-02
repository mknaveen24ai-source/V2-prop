import { randomUUID } from "node:crypto";
import {
  assertAccountDayWrite,
  assertExposureEntitlement,
  fundedNewsTriggerError,
  gateLifecycleForCommand,
  recordQualifyingAccountActivity,
  TradingEntitlementError,
  withLifecycleSavepoint,
  withSettlementTransaction as withTransaction,
  type DatabaseClient,
  type QueryResultRow,
} from "@propfirm/database";
import { decimalFromString, decimalToString } from "@propfirm/shared/decimal";
import type { OrderRecord, OrderSide, OrderStatus, OrderType } from "../domain/index.js";
import {
  OrderPersistenceFailure,
  type OpeningExecutionPersistencePort,
  type OpeningPositionRecord,
  type PersistOpeningExecutionInput,
  type PersistOpeningExecutionResult,
} from "../application/ports.js";

interface OrderRow extends QueryResultRow {
  readonly id: string;
  readonly trading_account_id: string;
  readonly client_command_id: string;
  readonly order_type: OrderType;
  readonly side: OrderSide;
  readonly symbol: string;
  readonly requested_volume: string;
  readonly requested_price: string | null;
  readonly stop_loss: string | null;
  readonly take_profit: string | null;
  readonly status: OrderStatus;
  readonly created_at: Date;
  readonly activated_at: Date | null;
  readonly triggered_at: Date | null;
  readonly filled_at: Date | null;
  readonly cancelled_at: Date | null;
  readonly rejected_at: Date | null;
  readonly rejection_code: string | null;
  readonly version: string;
}

interface AccountRow extends QueryResultRow {
  readonly balance: string;
  readonly status: string;
  readonly purpose: string;
  readonly rule_snapshot_version: number;
  readonly starting_balance: string;
}

interface SpecialRuleRow extends QueryResultRow {
  readonly attempt_id: string;
  readonly special_rule_type: "NONE" | "PRECISION_SCORE" | "AXIS_IDEA_RISK";
  readonly axis_max_combined_planned_risk_percent: string | null;
}

interface ActiveIdeaRow extends QueryResultRow {
  readonly id: string;
  readonly planned_loss: string;
  readonly open_exposure: string;
}

interface CountRow extends QueryResultRow {
  readonly count: string;
}

interface RequiredMarginRow extends QueryResultRow {
  readonly required_margin: string;
}

interface PositionRow extends QueryResultRow {
  readonly id: string;
  readonly trading_account_id: string;
  readonly symbol: string;
  readonly side: OrderSide;
  readonly initial_volume: string;
  readonly open_volume: string;
  readonly entry_price: string;
  readonly required_margin?: string | null;
  readonly stop_loss: string | null;
  readonly take_profit: string | null;
  readonly opened_at: Date;
  readonly status: "OPEN" | "CLOSING" | "CLOSED";
  readonly version: string;
}

const ORDER_COLUMNS = `id, trading_account_id, client_command_id, order_type, side, symbol,
  requested_volume, requested_price, stop_loss, take_profit, status, created_at, activated_at,
  triggered_at, filled_at, cancelled_at, rejected_at, rejection_code, version`;

function mapOrder(row: OrderRow): OrderRecord {
  return Object.freeze({
    id: row.id,
    accountId: row.trading_account_id,
    clientCommandId: row.client_command_id,
    orderType: row.order_type,
    side: row.side,
    symbol: row.symbol,
    requestedVolume: row.requested_volume,
    requestedPrice: row.requested_price,
    stopLoss: row.stop_loss,
    takeProfit: row.take_profit,
    status: row.status,
    createdAt: row.created_at,
    activatedAt: row.activated_at,
    triggeredAt: row.triggered_at,
    filledAt: row.filled_at,
    cancelledAt: row.cancelled_at,
    rejectedAt: row.rejected_at,
    rejectionCode: row.rejection_code,
    version: BigInt(row.version),
  });
}

function mapPosition(
  row: PositionRow,
  requiredMargin = row.required_margin,
): OpeningPositionRecord {
  if (requiredMargin === null || requiredMargin === undefined) {
    throw new OrderPersistenceFailure("Opening position required margin is unavailable");
  }
  canonical(requiredMargin, "requiredMargin", "positive");
  return Object.freeze({
    id: row.id,
    tradingAccountId: row.trading_account_id,
    symbol: row.symbol,
    side: row.side,
    initialVolume: row.initial_volume,
    openVolume: row.open_volume,
    entryPrice: row.entry_price,
    requiredMargin,
    stopLoss: row.stop_loss,
    takeProfit: row.take_profit,
    openedAt: row.opened_at,
    status: row.status,
    version: BigInt(row.version),
  });
}

function canonical(value: string, field: string, minimum: "positive" | "non-negative" | "any") {
  try {
    if (typeof value !== "string") throw new Error();
    const parsed = decimalFromString(value);
    if (minimum === "positive" && !parsed.greaterThan(0)) throw new Error();
    if (minimum === "non-negative" && parsed.isNegative()) throw new Error();
    const normalized = decimalToString(parsed);
    const [integer = "", fraction = ""] = normalized.replace(/^-/, "").split(".");
    if (integer.length > 16 || fraction.length > 8) throw new Error();
    return normalized;
  } catch {
    throw new OrderPersistenceFailure(`${field} must be a canonical ${minimum} numeric(24,8)`);
  }
}

function validated(input: PersistOpeningExecutionInput) {
  if (
    input.policy.maxOpenPositions !== null &&
    (!Number.isSafeInteger(input.policy.maxOpenPositions) || input.policy.maxOpenPositions <= 0)
  ) {
    throw new OrderPersistenceFailure("maxOpenPositions must be a positive safe integer");
  }
  if (typeof input.policy.hedgingRestricted !== "boolean") {
    throw new OrderPersistenceFailure("hedgingRestricted must be a resolved boolean");
  }
  if (input.provider.trim().length === 0) {
    throw new OrderPersistenceFailure("provider is required");
  }
  for (const [field, date] of [
    ["providerTimestamp", input.providerTimestamp],
    ["executedAt", input.executedAt],
  ] as const) {
    if (!(date instanceof Date) || !Number.isFinite(date.getTime())) {
      throw new OrderPersistenceFailure(`${field} must be a valid Date`);
    }
  }
  return {
    rawProviderBid: canonical(input.rawProviderBid, "rawProviderBid", "positive"),
    rawProviderAsk: canonical(input.rawProviderAsk, "rawProviderAsk", "positive"),
    effectiveBid: canonical(input.effectiveBid, "effectiveBid", "positive"),
    effectiveAsk: canonical(input.effectiveAsk, "effectiveAsk", "positive"),
    spreadMarkupPoints: canonical(input.spreadMarkupPoints, "spreadMarkupPoints", "non-negative"),
    slippagePoints: canonical(input.slippagePoints, "slippagePoints", "non-negative"),
    baseExecutionPrice: canonical(input.baseExecutionPrice, "baseExecutionPrice", "positive"),
    executionPrice: canonical(input.executionPrice, "executionPrice", "positive"),
    commission: canonical(input.commission, "commission", "any"),
    swap: canonical(input.swap, "swap", "any"),
    requiredMargin: canonical(input.requiredMargin, "requiredMargin", "positive"),
  };
}

export class PostgresExecutionPersistence implements OpeningExecutionPersistencePort {
  constructor(private readonly database: DatabaseClient) {}

  async persistOpeningExecution(
    input: PersistOpeningExecutionInput,
  ): Promise<PersistOpeningExecutionResult> {
    const values = validated(input);
    try {
      const persisted = await withTransaction(this.database.pool, async (transaction) => {
        // Account -> order. READ COMMITTED sees preceding fills after waiting for the account lock.
        await transaction.query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED", []);
        const selectedAccount = await transaction.query<AccountRow>(
          `SELECT status, purpose, rule_snapshot_version, starting_balance, balance
             FROM trading_accounts
            WHERE id = $1
            FOR UPDATE`,
          [input.accountId],
        );
        const account = selectedAccount.rows[0];
        const replayOrder = await transaction.query<OrderRow>(
          `SELECT ${ORDER_COLUMNS} FROM orders WHERE id=$1`,
          [input.orderId],
        );
        if (replayOrder.rows[0]?.status !== "FILLED")
          await assertAccountDayWrite(transaction, input.accountId, input.executedAt);
        // Account -> lifecycle -> order. A filled replay never takes the lifecycle lock. A blocked
        // entry returns (committing any terminalization or expiry) and is refused after commit.
        const gate =
          replayOrder.rows[0]?.status === "FILLED"
            ? ({ kind: "NO_LIFECYCLE" } as const)
            : await gateLifecycleForCommand(transaction, input.accountId, "ENTRY");
        if (gate.kind === "BLOCKED") {
          return Object.freeze({ outcome: "LIFECYCLE_BLOCKED" as const, code: gate.code });
        }
        const selected = await transaction.query<OrderRow>(
          `SELECT ${ORDER_COLUMNS} FROM orders WHERE id = $1 FOR UPDATE`,
          [input.orderId],
        );
        const order = selected.rows[0];
        if (order === undefined) return Object.freeze({ outcome: "NOT_FOUND" as const });
        if (order.trading_account_id !== input.accountId) {
          return Object.freeze({ outcome: "ACCOUNT_MISMATCH" as const });
        }
        if (order.status === "FILLED") {
          const existing = await transaction.query<PositionRow>(
            `SELECT p.*, e.required_margin FROM positions p JOIN trade_executions e ON e.position_id = p.id AND e.trading_account_id = p.trading_account_id
              WHERE e.order_id = $1 AND e.trading_account_id = $2 AND e.execution_type = 'OPEN'`,
            [order.id, input.accountId],
          );
          if (existing.rows.length !== 1 || existing.rows[0] === undefined)
            throw new Error("Filled order must identify exactly one opening position");
          return Object.freeze({
            outcome: "ALREADY_FILLED" as const,
            order: mapOrder(order),
            position: mapPosition(existing.rows[0]),
          });
        }
        if (!(
          (order.order_type === "MARKET" &&
            input.expectedOrderStatus === "ACCEPTED" &&
            order.status === "ACCEPTED") ||
          ((order.order_type === "LIMIT" || order.order_type === "STOP") &&
            input.expectedOrderStatus === "TRIGGERED" &&
            order.status === "TRIGGERED")
        )) {
          return Object.freeze({ outcome: "STATUS_MISMATCH" as const });
        }

        if (account === undefined || account.status !== "ACTIVE") {
          return Object.freeze({ outcome: "ACCOUNT_INACTIVE" as const });
        }
        if (
          input.expectedBalance !== undefined &&
          !decimalFromString(account.balance).equals(input.expectedBalance)
        ) {
          throw new OrderPersistenceFailure(
            "Account balance changed; rehydrate risk authority before retrying execution",
          );
        }

        if (
          order.order_type === "LIMIT" &&
          (order.requested_price === null ||
            (order.side === "BUY"
              ? decimalFromString(values.executionPrice).greaterThan(order.requested_price)
              : decimalFromString(values.executionPrice).lessThan(order.requested_price)))
        ) {
          throw new OrderPersistenceFailure("LIMIT fill would violate its requested price");
        }

        if (input.policy.maxOpenPositions !== null) {
          const count = await transaction.query<CountRow>(
            `SELECT COUNT(*)::text AS count
               FROM positions
              WHERE trading_account_id = $1 AND status IN ('OPEN', 'CLOSING')`,
            [input.accountId],
          );
          if (count.rows[0] === undefined) throw new Error("Position count returned no row");
          if (BigInt(count.rows[0].count) >= BigInt(input.policy.maxOpenPositions)) {
            return Object.freeze({ outcome: "POSITION_LIMIT_REACHED" as const });
          }
        }
        if (
          (account.purpose === "CHALLENGE" || account.purpose === "COMPETITION") &&
          input.policy.hedgingRestricted
        ) {
          const opposite = order.side === "BUY" ? "SELL" : "BUY";
          const hedge = await transaction.query<QueryResultRow>(
            `SELECT id FROM positions
              WHERE trading_account_id = $1 AND symbol = $2 AND side = $3
                AND status IN ('OPEN', 'CLOSING')
              LIMIT 1`,
            [input.accountId, order.symbol, opposite],
          );
          if (hedge.rows[0] !== undefined) {
            return Object.freeze({ outcome: "HEDGING_RESTRICTED" as const });
          }
        }

        const specialRuleResult = await transaction.query<SpecialRuleRow>(
          `SELECT attempts.id AS attempt_id,versions.special_rule_type,
                  versions.axis_max_combined_planned_risk_percent::text
             FROM challenge_phase_attempts attempts
             JOIN challenge_phases phases ON phases.id=attempts.challenge_phase_id
             JOIN challenges challenges ON challenges.id=phases.challenge_id
             JOIN challenge_model_rule_versions versions
               ON versions.id=challenges.model_rule_version_id
              AND versions.model_id=challenges.challenge_model_id
            WHERE attempts.trading_account_id=$1`,
          [input.accountId],
        );
        const specialRule = specialRuleResult.rows[0];
        let activeIdea: ActiveIdeaRow | undefined;
        let combinedPlannedLoss: string | undefined;
        let combinedPlannedRiskPercent: string | undefined;
        if (specialRule !== undefined && specialRule.special_rule_type !== "NONE") {
          const evidence = input.plannedRiskEvidence;
          if (
            evidence === undefined ||
            evidence.specialRuleType !== specialRule.special_rule_type
          ) {
            throw new OrderPersistenceFailure("Authoritative planned-risk evidence is required");
          }
          const plannedLoss = canonical(evidence.plannedLoss, "plannedLoss", "non-negative");
          const ideaResult = await transaction.query<ActiveIdeaRow>(
            `SELECT id,planned_loss::text,open_exposure::text
               FROM challenge_trading_ideas
              WHERE trading_account_id=$1 AND symbol=$2 AND direction=$3 AND status='ACTIVE'
              FOR UPDATE`,
            [input.accountId, order.symbol, order.side],
          );
          activeIdea = ideaResult.rows[0];
          combinedPlannedLoss = decimalToString(
            decimalFromString(activeIdea?.planned_loss ?? "0").plus(plannedLoss),
          );
          combinedPlannedRiskPercent = decimalToString(
            decimalFromString(combinedPlannedLoss)
              .dividedBy(decimalFromString(account.starting_balance))
              .times(100),
          );
          if (
            specialRule.special_rule_type === "AXIS_IDEA_RISK" &&
            (specialRule.axis_max_combined_planned_risk_percent === null ||
              !evidence.validStopLoss ||
              decimalFromString(combinedPlannedRiskPercent).greaterThan(
                specialRule.axis_max_combined_planned_risk_percent,
              ))
          ) {
            return Object.freeze({ outcome: "PLANNED_RISK_LIMIT_EXCEEDED" as const });
          }
        }

        await assertExposureEntitlement(transaction, input.accountId, order.symbol);
        if (input.quoteValidUntil) {
          const at = (
            await transaction.query<{ at: Date } & QueryResultRow>(
              "SELECT public.prop_venturas_risk_now() AS at",
              [],
            )
          ).rows[0]!.at;
          if (!Number.isFinite(input.quoteValidUntil.getTime()) || at >= input.quoteValidUntil)
            throw new TradingEntitlementError("FEED_UNAVAILABLE");
        }
        try {
          input.validateQuote?.();
        } catch {
          throw new TradingEntitlementError("FEED_UNAVAILABLE");
        }
        const writeFill = async (): Promise<
          | {
              done: true;
              value: { filled: OrderRow; position: PositionRow; requiredMargin: string };
            }
          | { done: false }
        > => {
          const insertedPosition = await transaction.query<PositionRow>(
            `INSERT INTO positions
               (id, trading_account_id, symbol, side, initial_volume, open_volume, entry_price,
                stop_loss, take_profit, opened_at, status, version)
             VALUES ($1, $2, $3, $4, $5, $5, $6, $7, $8, $9, 'OPEN', 0)
             RETURNING id, trading_account_id, symbol, side, initial_volume, open_volume, entry_price,
                       stop_loss, take_profit, opened_at, status, version`,
            [
              input.positionId,
              input.accountId,
              order.symbol,
              order.side,
              order.requested_volume,
              values.executionPrice,
              order.stop_loss,
              order.take_profit,
              input.executedAt,
            ],
          );
          const position = insertedPosition.rows[0];
          if (position === undefined) throw new Error("Position insert returned no row");

          if (
            specialRule !== undefined &&
            specialRule.special_rule_type !== "NONE" &&
            input.plannedRiskEvidence !== undefined &&
            combinedPlannedLoss !== undefined &&
            combinedPlannedRiskPercent !== undefined
          ) {
            const ideaId = activeIdea?.id ?? randomUUID();
            if (activeIdea === undefined) {
              const sequenceResult = await transaction.query<
                { next_lifecycle: number } & QueryResultRow
              >(
                `SELECT COALESCE(MAX(lifecycle_number),0)::int + 1 AS next_lifecycle
                   FROM challenge_trading_ideas
                  WHERE trading_account_id=$1 AND symbol=$2 AND direction=$3`,
                [input.accountId, order.symbol, order.side],
              );
              await transaction.query(
                `INSERT INTO challenge_trading_ideas
                   (id,challenge_phase_attempt_id,trading_account_id,symbol,direction,
                    lifecycle_number,status,planned_loss,planned_risk_percent,valid_stop_loss,
                    open_exposure,opened_at,closed_at,created_at,updated_at)
                 VALUES ($1,$2,$3,$4,$5,$6,'ACTIVE',$7,$8,$9,$10,$11,NULL,$11,$11)`,
                [
                  ideaId,
                  specialRule.attempt_id,
                  input.accountId,
                  order.symbol,
                  order.side,
                  sequenceResult.rows[0]?.next_lifecycle ?? 1,
                  combinedPlannedLoss,
                  combinedPlannedRiskPercent,
                  input.plannedRiskEvidence.validStopLoss,
                  order.requested_volume,
                  input.executedAt,
                ],
              );
            } else {
              await transaction.query(
                `UPDATE challenge_trading_ideas
                    SET planned_loss=$2,planned_risk_percent=$3,
                        valid_stop_loss=valid_stop_loss AND $4,
                        open_exposure=open_exposure+$5,updated_at=$6
                  WHERE id=$1 AND status='ACTIVE'`,
                [
                  ideaId,
                  combinedPlannedLoss,
                  combinedPlannedRiskPercent,
                  input.plannedRiskEvidence.validStopLoss,
                  order.requested_volume,
                  input.executedAt,
                ],
              );
            }
            await transaction.query(
              `INSERT INTO challenge_idea_position_evidence
                 (id,trading_idea_id,position_id,entry_price,stop_loss,initial_volume,
                  planned_loss,captured_at)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
              [
                randomUUID(),
                ideaId,
                input.positionId,
                values.executionPrice,
                order.stop_loss,
                order.requested_volume,
                input.plannedRiskEvidence.plannedLoss,
                input.executedAt,
              ],
            );
          }

          const insertedExecution = await transaction.query<RequiredMarginRow>(
            `INSERT INTO trade_executions
               (id, trading_account_id, order_id, position_id, execution_type, symbol, side, volume,
                raw_provider_bid, raw_provider_ask, effective_bid, effective_ask, spread_markup_points,
                slippage_category, slippage_points, base_execution_price, execution_price, commission,
                swap, provider, provider_timestamp, executed_at, created_at, rule_snapshot_version, required_margin)
             VALUES
               ($1, $2, $3, $4, 'OPEN', $5, $6, $7, $8, $9, $10, $11, $12, $13, $14,
                $15, $16, $17, $18, $19, $20, $21, $21, $22, $23)
             RETURNING required_margin`,
            [
              input.executionId,
              input.accountId,
              order.id,
              input.positionId,
              order.symbol,
              order.side,
              order.requested_volume,
              values.rawProviderBid,
              values.rawProviderAsk,
              values.effectiveBid,
              values.effectiveAsk,
              values.spreadMarkupPoints,
              input.slippageCategory,
              values.slippagePoints,
              values.baseExecutionPrice,
              values.executionPrice,
              values.commission,
              values.swap,
              input.provider,
              input.providerTimestamp,
              input.executedAt,
              account.rule_snapshot_version,
              values.requiredMargin,
            ],
          );
          const persistedRequiredMargin = insertedExecution.rows[0]?.required_margin;
          if (persistedRequiredMargin === undefined) {
            throw new Error("Opening execution insert returned no required margin");
          }

          const updated = await transaction.query<OrderRow>(
            `UPDATE orders
                SET status = 'FILLED', filled_at = $2, version = version + 1
              WHERE id = $1 AND status = $3 AND version = $4
              RETURNING ${ORDER_COLUMNS}`,
            [order.id, input.executedAt, input.expectedOrderStatus, order.version],
          );
          const filled = updated.rows[0];
          if (filled === undefined)
            throw new Error("Locked order could not be filled at its current version");
          if (gate.kind === "CLEAR") {
            const activity = await recordQualifyingAccountActivity(
              transaction,
              gate.lifecycle,
              {
                tradingAccountId: input.accountId,
                source: {
                  type: "TRADE_EXECUTION",
                  executionId: input.executionId,
                  executionType: "OPEN",
                  closeReason: null,
                  viaPendingOrder: order.order_type !== "MARKET",
                },
                sourceVersion: 0n,
              },
              { coverage: gate.coverage },
            );
            if (activity.kind === "BLOCKED") return { done: false };
          }
          return {
            done: true,
            value: { filled, position, requiredMargin: persistedRequiredMargin },
          };
        };
        let fill: { filled: OrderRow; position: PositionRow; requiredMargin: string };
        if (gate.kind === "CLEAR") {
          const guarded = await withLifecycleSavepoint(transaction, input.accountId, writeFill);
          if (guarded.kind === "BLOCKED") {
            return Object.freeze({
              outcome: "LIFECYCLE_BLOCKED" as const,
              code: guarded.gate.code,
            });
          }
          fill = guarded.value;
        } else {
          const direct = await writeFill();
          if (!direct.done) throw new Error("Lifecycle-free fill unexpectedly blocked");
          fill = direct.value;
        }
        return Object.freeze({
          outcome: "FILLED" as const,
          order: mapOrder(fill.filled),
          position: mapPosition(fill.position, fill.requiredMargin),
        });
      });
      if (persisted.outcome === "LIFECYCLE_BLOCKED") {
        throw new TradingEntitlementError(persisted.code);
      }
      return persisted;
    } catch (error: unknown) {
      const newsError = fundedNewsTriggerError(error);
      if (newsError) throw newsError;
      if (error instanceof TradingEntitlementError || error instanceof OrderPersistenceFailure)
        throw error;
      throw new OrderPersistenceFailure("Unable to atomically persist opening execution", {
        cause: error,
      });
    }
  }
}
