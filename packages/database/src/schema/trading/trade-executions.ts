import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { orders } from "./orders.js";
import { positions } from "./positions.js";
import { tradingAccounts } from "./trading-accounts.js";

export const EXECUTION_TYPES = [
  "OPEN",
  "CLOSE",
  "PARTIAL_CLOSE",
  "SL",
  "TP",
  "LIQUIDATION",
  "PENDING_TRIGGER",
] as const;
export const CLOSE_REASONS = [
  "MANUAL",
  "STOP_LOSS",
  "TAKE_PROFIT",
  "BREACH_LIQUIDATION",
  "NEWS_WINDOW",
  "COMPETITION_END",
  "FRIDAY_SESSION_CLOSE",
  "SUBSCRIPTION_EXPIRY",
  "EVALUATION_QUALIFICATION",
  "ACCOUNT_TERMINATION",
] as const;
export type CloseReason = (typeof CLOSE_REASONS)[number];
export const EXECUTION_SIDES = ["BUY", "SELL"] as const;
export const SLIPPAGE_CATEGORIES = ["MARKET", "STOP_TRIGGER", "STOP_LOSS", "TAKE_PROFIT"] as const;

export type ExecutionType = (typeof EXECUTION_TYPES)[number];
export type ExecutionSide = (typeof EXECUTION_SIDES)[number];
export type SlippageCategory = (typeof SLIPPAGE_CATEGORIES)[number];

export const tradeExecutions = pgTable(
  "trade_executions",
  {
    id: uuid("id").primaryKey(),
    tradingAccountId: uuid("trading_account_id")
      .notNull()
      .references(() => tradingAccounts.id, {
        onDelete: "no action",
        onUpdate: "no action",
      }),
    orderId: uuid("order_id").references(() => orders.id, {
      onDelete: "no action",
      onUpdate: "no action",
    }),
    positionId: uuid("position_id").references(() => positions.id, {
      onDelete: "no action",
      onUpdate: "no action",
    }),
    executionType: text("execution_type").$type<ExecutionType>().notNull(),
    closeReason: text("close_reason").$type<CloseReason>(),
    symbol: text("symbol").notNull(),
    side: text("side").$type<ExecutionSide>().notNull(),
    volume: numeric("volume", { precision: 24, scale: 8, mode: "string" }).notNull(),
    rawProviderBid: numeric("raw_provider_bid", { precision: 24, scale: 8, mode: "string" }),
    rawProviderAsk: numeric("raw_provider_ask", { precision: 24, scale: 8, mode: "string" }),
    effectiveBid: numeric("effective_bid", { precision: 24, scale: 8, mode: "string" }),
    effectiveAsk: numeric("effective_ask", { precision: 24, scale: 8, mode: "string" }),
    spreadMarkupPoints: numeric("spread_markup_points", {
      precision: 24,
      scale: 8,
      mode: "string",
    })
      .default(sql`0`)
      .notNull(),
    slippageCategory: text("slippage_category").$type<SlippageCategory>(),
    slippagePoints: numeric("slippage_points", {
      precision: 24,
      scale: 8,
      mode: "string",
    })
      .default(sql`0`)
      .notNull(),
    baseExecutionPrice: numeric("base_execution_price", {
      precision: 24,
      scale: 8,
      mode: "string",
    }),
    executionPrice: numeric("execution_price", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
    // Opening margin evidence; legacy and non-opening executions may be null.
    requiredMargin: numeric("required_margin", { precision: 24, scale: 8, mode: "string" }),
    commission: numeric("commission", { precision: 24, scale: 8, mode: "string" })
      .default(sql`0`)
      .notNull(),
    swap: numeric("swap", { precision: 24, scale: 8, mode: "string" })
      .default(sql`0`)
      .notNull(),
    grossRealizedPnl: numeric("gross_realized_pnl", {
      precision: 24,
      scale: 8,
      mode: "string",
    }),
    netRealizedPnl: numeric("net_realized_pnl", {
      precision: 24,
      scale: 8,
      mode: "string",
    }),
    provider: text("provider"),
    providerReference: text("provider_reference"),
    providerTimestamp: timestamp("provider_timestamp", { withTimezone: true }),
    executedAt: timestamp("executed_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    executionConfigVersion: integer("execution_config_version"),
    ruleSnapshotVersion: integer("rule_snapshot_version"),
  },
  (table) => [
    index("trade_executions_account_executed_idx").on(
      table.tradingAccountId,
      table.executedAt.desc(),
    ),
    index("trade_executions_order_idx").on(table.orderId),
    index("trade_executions_position_executed_idx").on(table.positionId, table.executedAt),
    index("trade_executions_symbol_executed_idx").on(table.symbol, table.executedAt.desc()),
    index("trade_executions_provider_reference_idx").on(table.provider, table.providerReference),
    check(
      "trade_executions_execution_type_check",
      sql`${table.executionType} IN ('OPEN', 'CLOSE', 'PARTIAL_CLOSE', 'SL', 'TP', 'LIQUIDATION', 'PENDING_TRIGGER')`,
    ),
    check(
      "trade_executions_close_reason_check",
      sql`${table.closeReason} IS NULL OR ${table.closeReason} IN ('MANUAL', 'STOP_LOSS', 'TAKE_PROFIT', 'BREACH_LIQUIDATION', 'NEWS_WINDOW', 'COMPETITION_END', 'FRIDAY_SESSION_CLOSE', 'SUBSCRIPTION_EXPIRY', 'EVALUATION_QUALIFICATION', 'ACCOUNT_TERMINATION')`,
    ),
    check("trade_executions_side_check", sql`${table.side} IN ('BUY', 'SELL')`),
    check("trade_executions_volume_check", sql`${table.volume} > 0`),
    check(
      "trade_executions_raw_provider_bid_check",
      sql`${table.rawProviderBid} IS NULL OR ${table.rawProviderBid} > 0`,
    ),
    check(
      "trade_executions_raw_provider_ask_check",
      sql`${table.rawProviderAsk} IS NULL OR ${table.rawProviderAsk} > 0`,
    ),
    check(
      "trade_executions_effective_bid_check",
      sql`${table.effectiveBid} IS NULL OR ${table.effectiveBid} > 0`,
    ),
    check(
      "trade_executions_effective_ask_check",
      sql`${table.effectiveAsk} IS NULL OR ${table.effectiveAsk} > 0`,
    ),
    check("trade_executions_spread_markup_points_check", sql`${table.spreadMarkupPoints} >= 0`),
    check(
      "trade_executions_slippage_category_check",
      sql`${table.slippageCategory} IS NULL OR ${table.slippageCategory} IN ('MARKET', 'STOP_TRIGGER', 'STOP_LOSS', 'TAKE_PROFIT')`,
    ),
    check(
      "trade_executions_base_execution_price_check",
      sql`${table.baseExecutionPrice} IS NULL OR ${table.baseExecutionPrice} > 0`,
    ),
    check("trade_executions_execution_price_check", sql`${table.executionPrice} > 0`),
    check(
      "trade_executions_required_margin_check",
      sql`${table.requiredMargin} IS NULL OR ${table.requiredMargin} > 0`,
    ),
  ],
);

export type TradeExecution = typeof tradeExecutions.$inferSelect;
export type NewTradeExecution = typeof tradeExecutions.$inferInsert;
