import { withTransaction, type DatabaseClient, type QueryResultRow } from "@propfirm/database";
import { decimalFromString, decimalToString } from "@propfirm/shared/decimal";
import type {
  EngineHydrationRepository,
  EngineHydrationSnapshot,
  HydratedAcceptedOrder,
  HydratedDailyRiskState,
  HydratedDrawdownState,
  HydratedPendingOrder,
  HydratedPosition,
  HydratedTradingAccount,
  HydratedTriggeredOrder,
} from "../index.js";

interface AccountRow extends QueryResultRow {
  readonly id: string;
  readonly user_id: string;
  readonly public_account_id: string;
  readonly purpose: HydratedTradingAccount["purpose"];
  readonly status: HydratedTradingAccount["status"];
  readonly currency: "USD";
  readonly starting_balance: string;
  readonly funded_original_starting_balance: string | null;
  readonly balance: string;
  readonly equity_snapshot: string;
  readonly floating_pnl_snapshot: string;
  readonly realized_pnl_snapshot: string;
  readonly used_margin_snapshot: string;
  readonly rule_snapshot: unknown;
  readonly rule_snapshot_version: number;
  readonly active_rule_version: number | null;
  readonly active_daily_loss_percent: string | null;
  readonly active_overall_loss_percent: string | null;
  readonly version: string;
  readonly day_starting_day: string | null;
  readonly day_effective_day: string | null;
  readonly day_status: string | null;
  readonly day_history_issue: Record<string, unknown> | null;
}

interface PositionRow extends QueryResultRow {
  readonly id: string;
  readonly trading_account_id: string;
  readonly symbol: string;
  readonly side: HydratedPosition["side"];
  readonly open_volume: string;
  readonly initial_volume: string;
  readonly entry_price: string;
  readonly required_margin: string | null;
  readonly opening_execution_count: string;
  readonly stop_loss: string | null;
  readonly take_profit: string | null;
  readonly status: HydratedPosition["status"];
  readonly version: string;
}

interface OrderRow extends QueryResultRow {
  readonly id: string;
  readonly trading_account_id: string;
  readonly order_type: HydratedPendingOrder["orderType"] | HydratedAcceptedOrder["orderType"];
  readonly side: HydratedPendingOrder["side"];
  readonly symbol: string;
  readonly requested_volume: string;
  readonly requested_price: string | null;
  readonly stop_loss: string | null;
  readonly take_profit: string | null;
  readonly status: "PENDING" | "ACCEPTED" | "TRIGGERED";
  readonly created_at: Date;
  readonly version: string;
}

interface DailyRiskRow extends QueryResultRow {
  readonly trading_account_id: string;
  readonly broker_trading_day: string;
  readonly reference_balance: string;
  readonly reference_equity: string | null;
  readonly daily_reference: string;
  readonly daily_floor: string;
  readonly rule_snapshot_version: number;
}

interface DrawdownRow extends QueryResultRow {
  readonly trading_account_id: string;
  readonly drawdown_type: HydratedDrawdownState["drawdownType"];
  readonly highest_balance: string | null;
  readonly reference_balance: string | null;
  readonly current_floor: string;
  readonly rule_percent: string;
  readonly version: string;
}

interface EventSequenceRow extends QueryResultRow {
  readonly trading_account_id: string;
  readonly last_sequence: string;
}

interface PingRow extends QueryResultRow {
  readonly healthy: number;
}

function groupByAccount<Row extends { readonly trading_account_id: string }>(
  rows: readonly Row[],
): Map<string, Row[]> {
  const grouped = new Map<string, Row[]>();
  for (const row of rows) {
    const values = grouped.get(row.trading_account_id) ?? [];
    values.push(row);
    grouped.set(row.trading_account_id, values);
  }
  return grouped;
}

export class PostgresEngineHydrationRepository implements EngineHydrationRepository {
  constructor(private readonly database: DatabaseClient) {}

  async load(): Promise<EngineHydrationSnapshot> {
    return this.#load(null);
  }

  async loadAccount(accountId: string): Promise<HydratedTradingAccount | null> {
    const snapshot = await this.#load(accountId);
    return snapshot.accounts[0] ?? null;
  }

  async #load(accountId: string | null): Promise<EngineHydrationSnapshot> {
    return withTransaction(this.database.pool, async (transaction) => {
      await transaction.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY", []);
      const accountsResult = await transaction.query<AccountRow>(
        `SELECT account.id,account.user_id,account.public_account_id,account.purpose,
                account.status,account.currency,account.starting_balance,account.balance,
                account.equity_snapshot,account.floating_pnl_snapshot,
                account.realized_pnl_snapshot,account.used_margin_snapshot,
                account.rule_snapshot,account.rule_snapshot_version,account.version,
                funded.original_funded_size::text AS funded_original_starting_balance,
                active_rule.rule_version AS active_rule_version,
                active_rule.daily_loss_percent::text AS active_daily_loss_percent,
                active_rule.overall_loss_percent::text AS active_overall_loss_percent,
                day.starting_day::text AS day_starting_day,day.effective_day::text AS day_effective_day,
                day.status AS day_status,
                public.account_day_history_issue(account.id,(public.prop_venturas_risk_now() AT TIME ZONE 'UTC')::date) AS day_history_issue
           FROM trading_accounts account
           LEFT JOIN account_day_authorities day ON day.trading_account_id=account.id
           LEFT JOIN funded_account_instances funded_instance ON funded_instance.trading_account_id=account.id
           LEFT JOIN funded_accounts funded ON funded.id=funded_instance.funded_account_id
           LEFT JOIN LATERAL (
             SELECT version.rule_version,version.daily_loss_percent,version.overall_loss_percent
               FROM challenge_phase_attempts attempt
               JOIN challenge_phases phase ON phase.id=attempt.challenge_phase_id
               JOIN challenges challenge ON challenge.id=phase.challenge_id
               JOIN challenge_model_rule_versions version
                 ON version.id=challenge.model_rule_version_id
                AND version.model_id=challenge.challenge_model_id
              WHERE attempt.trading_account_id=account.id AND account.purpose='CHALLENGE'
              ORDER BY version.rule_version DESC
              LIMIT 1
           ) active_rule ON TRUE
          WHERE account.status IN ('ACTIVE', 'LOCKED', 'BREACH_PROCESSING')
            AND ($1::uuid IS NULL OR account.id=$1)
          ORDER BY account.id`,
        [accountId],
      );
      const accountIds = accountsResult.rows.map((row) => row.id);
      if (accountIds.length === 0) {
        return Object.freeze({ accounts: Object.freeze([]), hydratedAt: new Date() });
      }

      const positionsResult = await transaction.query<PositionRow>(
        `SELECT p.id, p.trading_account_id, p.symbol, p.side, p.open_volume, p.initial_volume, p.entry_price,
                    p.stop_loss, p.take_profit, p.status, p.version,
                    opening.required_margin, opening.opening_execution_count
               FROM positions p
               LEFT JOIN LATERAL (
                 SELECT MIN(e.required_margin) AS required_margin,
                        COUNT(*)::text AS opening_execution_count
                   FROM trade_executions e
                  WHERE e.position_id = p.id
                    AND e.trading_account_id = p.trading_account_id
                    AND e.execution_type = 'OPEN'
               ) opening ON TRUE
              WHERE p.trading_account_id = ANY($1::uuid[])
                AND p.status IN ('OPEN', 'CLOSING')
              ORDER BY p.trading_account_id, p.id`,
        [accountIds],
      );
      const ordersResult = await transaction.query<OrderRow>(
        `SELECT id, trading_account_id, order_type, side, symbol, requested_volume,
                    requested_price, stop_loss, take_profit, status, created_at, version
               FROM orders
              WHERE trading_account_id = ANY($1::uuid[])
                AND (status = 'PENDING' OR (status = 'ACCEPTED' AND order_type = 'MARKET')
                     OR (status = 'TRIGGERED' AND order_type IN ('LIMIT', 'STOP')))
              ORDER BY trading_account_id, id`,
        [accountIds],
      );
      const dailyRiskResult = await transaction.query<DailyRiskRow>(
        `SELECT DISTINCT ON (trading_account_id)
                    trading_account_id, broker_trading_day::text, reference_balance,
                    reference_equity, daily_reference, daily_floor, rule_snapshot_version
               FROM daily_risk_states
              WHERE trading_account_id = ANY($1::uuid[])
                AND trading_account_id IN (SELECT id FROM trading_accounts WHERE purpose <> 'FUNDED')
              ORDER BY trading_account_id, broker_trading_day DESC`,
        [accountIds],
      );
      const drawdownResult = await transaction.query<DrawdownRow>(
        `SELECT trading_account_id, drawdown_type, highest_balance, reference_balance,
                    current_floor, rule_percent, version
               FROM drawdown_states
              WHERE trading_account_id = ANY($1::uuid[])
              ORDER BY trading_account_id`,
        [accountIds],
      );
      const sequenceResult = await transaction.query<EventSequenceRow>(
        `SELECT trading_account_id, MAX(sequence)::text AS last_sequence
               FROM account_events
              WHERE trading_account_id = ANY($1::uuid[])
              GROUP BY trading_account_id`,
        [accountIds],
      );

      const positions = groupByAccount(positionsResult.rows);
      const orders = groupByAccount(ordersResult.rows);
      const dailyRisk = new Map(dailyRiskResult.rows.map((row) => [row.trading_account_id, row]));
      const drawdown = new Map(drawdownResult.rows.map((row) => [row.trading_account_id, row]));
      const sequences = new Map(
        sequenceResult.rows.map((row) => [row.trading_account_id, BigInt(row.last_sequence)]),
      );

      const accounts = accountsResult.rows.map((row): HydratedTradingAccount => {
        const daily = dailyRisk.get(row.id);
        const drawdownState = drawdown.get(row.id);
        if (
          row.active_rule_version !== null &&
          (row.active_daily_loss_percent === null || row.active_overall_loss_percent === null)
        ) {
          throw new Error(`Active challenge rule is incomplete for account ${row.id}`);
        }
        const ruleSnapshot =
          row.active_rule_version === null
            ? row.rule_snapshot
            : Object.freeze({
                ...(typeof row.rule_snapshot === "object" &&
                row.rule_snapshot !== null &&
                !Array.isArray(row.rule_snapshot)
                  ? row.rule_snapshot
                  : {}),
                ruleVersion: row.active_rule_version,
                dailyLossPercent: row.active_daily_loss_percent,
                overallLossPercent: row.active_overall_loss_percent,
              });
        return Object.freeze({
          id: row.id,
          dailyRiskAuthority: Object.freeze({
            startingDay: row.day_starting_day,
            effectiveDay: row.day_effective_day,
            status: row.day_status ?? "MISSING",
            historyIssue: row.day_history_issue,
          }),
          userId: row.user_id,
          publicAccountId: row.public_account_id,
          purpose: row.purpose,
          status: row.status,
          currency: row.currency,
          startingBalance: row.starting_balance,
          ...(row.purpose === "FUNDED"
            ? { fundedOriginalStartingBalance: row.funded_original_starting_balance }
            : {}),
          balance: row.balance,
          equitySnapshot: row.equity_snapshot,
          floatingPnlSnapshot: row.floating_pnl_snapshot,
          realizedPnlSnapshot: row.realized_pnl_snapshot,
          usedMarginSnapshot: row.used_margin_snapshot,
          freeMarginSnapshot: decimalToString(
            decimalFromString(row.equity_snapshot).minus(
              decimalFromString(row.used_margin_snapshot),
            ),
          ),
          riskAvailability: "UNAVAILABLE",
          riskAsOf: null,
          ruleSnapshot,
          ruleSnapshotVersion: row.active_rule_version ?? row.rule_snapshot_version,
          version: BigInt(row.version),
          nextEventSequence: (sequences.get(row.id) ?? 0n) + 1n,
          positions: Object.freeze(
            (positions.get(row.id) ?? []).map((position): HydratedPosition =>
              Object.freeze({
                id: position.id,
                tradingAccountId: position.trading_account_id,
                symbol: position.symbol,
                side: position.side,
                openVolume: position.open_volume,
                initialVolume: position.initial_volume,
                entryPrice: position.entry_price,
                requiredMargin:
                  position.opening_execution_count === "1" ? position.required_margin : null,
                stopLoss: position.stop_loss,
                takeProfit: position.take_profit,
                status: position.status,
                version: BigInt(position.version),
              }),
            ),
          ),
          pendingOrders: Object.freeze(
            (orders.get(row.id) ?? [])
              .filter((order) => order.status === "PENDING")
              .map((order): HydratedPendingOrder => {
                if (
                  (order.order_type !== "LIMIT" && order.order_type !== "STOP") ||
                  order.requested_price === null
                ) {
                  throw new Error(`Pending order ${order.id} has invalid durable state`);
                }
                return Object.freeze({
                  id: order.id,
                  tradingAccountId: order.trading_account_id,
                  orderType: order.order_type,
                  side: order.side,
                  symbol: order.symbol,
                  requestedVolume: order.requested_volume,
                  requestedPrice: order.requested_price,
                  stopLoss: order.stop_loss,
                  takeProfit: order.take_profit,
                  version: BigInt(order.version),
                });
              }),
          ),
          triggeredOrders: Object.freeze(
            (orders.get(row.id) ?? [])
              .filter((order) => order.status === "TRIGGERED")
              .map((order): HydratedTriggeredOrder => {
                if (
                  (order.order_type !== "LIMIT" && order.order_type !== "STOP") ||
                  order.requested_price === null
                ) {
                  throw new Error(`Triggered order ${order.id} has invalid durable state`);
                }
                return Object.freeze({
                  id: order.id,
                  tradingAccountId: order.trading_account_id,
                  orderType: order.order_type,
                  side: order.side,
                  symbol: order.symbol,
                  requestedVolume: order.requested_volume,
                  requestedPrice: order.requested_price,
                  stopLoss: order.stop_loss,
                  takeProfit: order.take_profit,
                  version: BigInt(order.version),
                });
              }),
          ),
          acceptedOrders: Object.freeze(
            (orders.get(row.id) ?? [])
              .filter((order) => order.status === "ACCEPTED")
              .map((order): HydratedAcceptedOrder => {
                if (order.order_type !== "MARKET" || order.requested_price !== null) {
                  throw new Error(`Accepted order ${order.id} has invalid durable state`);
                }
                return Object.freeze({
                  id: order.id,
                  tradingAccountId: order.trading_account_id,
                  orderType: order.order_type,
                  side: order.side,
                  symbol: order.symbol,
                  requestedVolume: order.requested_volume,
                  requestedPrice: order.requested_price,
                  stopLoss: order.stop_loss,
                  takeProfit: order.take_profit,
                  version: BigInt(order.version),
                  // D-69: the durable accepted time, the only clock for stale-at-recovery age.
                  acceptedAt: new Date(order.created_at),
                });
              }),
          ),
          dailyRiskState:
            daily === undefined
              ? null
              : Object.freeze({
                  brokerTradingDay: daily.broker_trading_day,
                  referenceBalance: daily.reference_balance,
                  referenceEquity: daily.reference_equity,
                  dailyReference: daily.daily_reference,
                  dailyFloor: daily.daily_floor,
                  ruleSnapshotVersion: daily.rule_snapshot_version,
                } satisfies HydratedDailyRiskState),
          drawdownState:
            drawdownState === undefined
              ? null
              : Object.freeze({
                  drawdownType: drawdownState.drawdown_type,
                  highestBalance: drawdownState.highest_balance,
                  referenceBalance: drawdownState.reference_balance,
                  currentFloor: drawdownState.current_floor,
                  rulePercent: drawdownState.rule_percent,
                  version: BigInt(drawdownState.version),
                } satisfies HydratedDrawdownState),
        });
      });

      return Object.freeze({ accounts: Object.freeze(accounts), hydratedAt: new Date() });
    });
  }

  async ping(): Promise<boolean> {
    try {
      const result = await this.database.query<PingRow>("SELECT 1 AS healthy", []);
      return result.rows[0]?.healthy === 1;
    } catch {
      return false;
    }
  }
}
