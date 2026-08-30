import { sql } from "drizzle-orm";
import { bigint, check, numeric, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { tradingAccounts } from "../trading/trading-accounts.js";

export const DRAWDOWN_TYPES = ["TRAILING_BALANCE", "STATIC"] as const;

export type DrawdownType = (typeof DRAWDOWN_TYPES)[number];

export const drawdownStates = pgTable(
  "drawdown_states",
  {
    tradingAccountId: uuid("trading_account_id")
      .primaryKey()
      .references(() => tradingAccounts.id, { onDelete: "no action", onUpdate: "no action" }),
    drawdownType: text("drawdown_type").$type<DrawdownType>().notNull(),
    highestBalance: numeric("highest_balance", { precision: 24, scale: 8, mode: "string" }),
    referenceBalance: numeric("reference_balance", { precision: 24, scale: 8, mode: "string" }),
    currentFloor: numeric("current_floor", { precision: 24, scale: 8, mode: "string" }).notNull(),
    rulePercent: numeric("rule_percent", { precision: 12, scale: 8, mode: "string" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (table) => [
    check(
      "drawdown_states_drawdown_type_check",
      sql`${table.drawdownType} IN ('TRAILING_BALANCE', 'STATIC')`,
    ),
    check(
      "drawdown_states_subtype_check",
      sql`(${table.drawdownType} = 'TRAILING_BALANCE' AND ${table.highestBalance} IS NOT NULL AND ${table.referenceBalance} IS NULL) OR (${table.drawdownType} = 'STATIC' AND ${table.referenceBalance} IS NOT NULL AND ${table.highestBalance} IS NULL)`,
    ),
    check(
      "drawdown_states_rule_percent_check",
      sql`${table.rulePercent} > 0 AND ${table.rulePercent} <= 100`,
    ),
    check("drawdown_states_version_check", sql`${table.version} >= 0`),
  ],
);

export type DrawdownState = typeof drawdownStates.$inferSelect;
export type NewDrawdownState = typeof drawdownStates.$inferInsert;
