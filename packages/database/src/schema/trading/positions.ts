import { sql } from "drizzle-orm";
import { bigint, check, index, numeric, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import type { OrderSide } from "./orders.js";
import { tradingAccounts } from "./trading-accounts.js";

export const POSITION_STATUSES = ["OPEN", "CLOSING", "CLOSED"] as const;

export type PositionStatus = (typeof POSITION_STATUSES)[number];

export const positions = pgTable(
  "positions",
  {
    id: uuid("id").primaryKey(),
    tradingAccountId: uuid("trading_account_id")
      .notNull()
      .references(() => tradingAccounts.id, {
        onDelete: "no action",
        onUpdate: "no action",
      }),
    symbol: text("symbol").notNull(),
    side: text("side").$type<OrderSide>().notNull(),
    initialVolume: numeric("initial_volume", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
    openVolume: numeric("open_volume", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
    entryPrice: numeric("entry_price", { precision: 24, scale: 8, mode: "string" }).notNull(),
    stopLoss: numeric("stop_loss", { precision: 24, scale: 8, mode: "string" }),
    takeProfit: numeric("take_profit", { precision: 24, scale: 8, mode: "string" }),
    openedAt: timestamp("opened_at", { withTimezone: true }).notNull(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    status: text("status").$type<PositionStatus>().notNull(),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (table) => [
    index("positions_account_status_idx").on(table.tradingAccountId, table.status),
    index("positions_symbol_status_idx").on(table.symbol, table.status),
    index("positions_open_symbol_idx")
      .on(table.symbol)
      .where(sql`${table.status} = 'OPEN'`),
    check("positions_side_check", sql`${table.side} IN ('BUY', 'SELL')`),
    check("positions_initial_volume_check", sql`${table.initialVolume} > 0`),
    check("positions_open_volume_nonnegative_check", sql`${table.openVolume} >= 0`),
    check(
      "positions_open_volume_not_above_initial_check",
      sql`${table.openVolume} <= ${table.initialVolume}`,
    ),
    check("positions_entry_price_check", sql`${table.entryPrice} > 0`),
    check("positions_stop_loss_check", sql`${table.stopLoss} IS NULL OR ${table.stopLoss} > 0`),
    check(
      "positions_take_profit_check",
      sql`${table.takeProfit} IS NULL OR ${table.takeProfit} > 0`,
    ),
    check("positions_status_check", sql`${table.status} IN ('OPEN', 'CLOSING', 'CLOSED')`),
    check("positions_version_check", sql`${table.version} >= 0`),
    check(
      "positions_closed_state_check",
      sql`${table.status} <> 'CLOSED' OR (${table.openVolume} = 0 AND ${table.closedAt} IS NOT NULL)`,
    ),
  ],
);

export type Position = typeof positions.$inferSelect;
export type NewPosition = typeof positions.$inferInsert;
