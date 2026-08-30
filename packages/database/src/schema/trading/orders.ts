import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { tradingAccounts } from "./trading-accounts.js";

export const ORDER_TYPES = ["MARKET", "LIMIT", "STOP"] as const;
export const ORDER_SIDES = ["BUY", "SELL"] as const;
export const ORDER_STATUSES = [
  "PENDING",
  "ACCEPTED",
  "TRIGGERED",
  "FILLED",
  "CANCELLED",
  "REJECTED",
  "EXPIRED",
] as const;

export type OrderType = (typeof ORDER_TYPES)[number];
export type OrderSide = (typeof ORDER_SIDES)[number];
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const orders = pgTable(
  "orders",
  {
    id: uuid("id").primaryKey(),
    tradingAccountId: uuid("trading_account_id")
      .notNull()
      .references(() => tradingAccounts.id, {
        onDelete: "no action",
        onUpdate: "no action",
      }),
    clientCommandId: text("client_command_id").notNull(),
    orderType: text("order_type").$type<OrderType>().notNull(),
    side: text("side").$type<OrderSide>().notNull(),
    symbol: text("symbol").notNull(),
    requestedVolume: numeric("requested_volume", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
    requestedPrice: numeric("requested_price", { precision: 24, scale: 8, mode: "string" }),
    stopLoss: numeric("stop_loss", { precision: 24, scale: 8, mode: "string" }),
    takeProfit: numeric("take_profit", { precision: 24, scale: 8, mode: "string" }),
    status: text("status").$type<OrderStatus>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    activatedAt: timestamp("activated_at", { withTimezone: true }),
    triggeredAt: timestamp("triggered_at", { withTimezone: true }),
    filledAt: timestamp("filled_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    rejectedAt: timestamp("rejected_at", { withTimezone: true }),
    rejectionCode: text("rejection_code"),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (table) => [
    unique("orders_account_client_command_unique").on(
      table.tradingAccountId,
      table.clientCommandId,
    ),
    index("orders_account_status_created_idx").on(
      table.tradingAccountId,
      table.status,
      table.createdAt.desc(),
    ),
    index("orders_pending_account_created_idx")
      .on(table.tradingAccountId, table.createdAt)
      .where(sql`${table.status} = 'PENDING'`),
    index("orders_pending_symbol_price_idx")
      .on(table.symbol, table.requestedPrice)
      .where(sql`${table.status} = 'PENDING'`),
    check("orders_order_type_check", sql`${table.orderType} IN ('MARKET', 'LIMIT', 'STOP')`),
    check("orders_side_check", sql`${table.side} IN ('BUY', 'SELL')`),
    check("orders_requested_volume_check", sql`${table.requestedVolume} > 0`),
    check("orders_stop_loss_check", sql`${table.stopLoss} IS NULL OR ${table.stopLoss} > 0`),
    check("orders_take_profit_check", sql`${table.takeProfit} IS NULL OR ${table.takeProfit} > 0`),
    check(
      "orders_status_check",
      sql`${table.status} IN ('PENDING', 'ACCEPTED', 'TRIGGERED', 'FILLED', 'CANCELLED', 'REJECTED', 'EXPIRED')`,
    ),
    check("orders_version_check", sql`${table.version} >= 0`),
    check(
      "orders_type_requested_price_check",
      sql`(${table.orderType} = 'MARKET' AND ${table.requestedPrice} IS NULL) OR (${table.orderType} IN ('LIMIT', 'STOP') AND ${table.requestedPrice} IS NOT NULL AND ${table.requestedPrice} > 0)`,
    ),
  ],
);

export type Order = typeof orders.$inferSelect;
export type NewOrder = typeof orders.$inferInsert;
