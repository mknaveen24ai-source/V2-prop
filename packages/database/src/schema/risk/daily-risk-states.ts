import { sql } from "drizzle-orm";
import {
  check,
  date,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { tradingAccounts } from "../trading/trading-accounts.js";

export const DAILY_RISK_REFERENCE_SOURCES = [
  "STARTING_BALANCE",
  "EOD_MAX",
  "BROKER_DAY_START_BALANCE",
] as const;

export type DailyRiskReferenceSource = (typeof DAILY_RISK_REFERENCE_SOURCES)[number];

export const dailyRiskStates = pgTable(
  "daily_risk_states",
  {
    id: uuid("id").primaryKey(),
    tradingAccountId: uuid("trading_account_id")
      .notNull()
      .references(() => tradingAccounts.id, { onDelete: "no action", onUpdate: "no action" }),
    brokerTradingDay: date("broker_trading_day").notNull(),
    referenceBalance: numeric("reference_balance", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
    referenceEquity: numeric("reference_equity", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
    dailyReference: numeric("daily_reference", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
    dailyFloor: numeric("daily_floor", { precision: 24, scale: 8, mode: "string" }).notNull(),
    referenceSource: text("reference_source").$type<DailyRiskReferenceSource>().notNull(),
    capturedAt: timestamp("captured_at", { withTimezone: true }).notNull(),
    ruleSnapshotVersion: integer("rule_snapshot_version").notNull(),
  },
  (table) => [
    unique("daily_risk_states_account_broker_day_unique").on(
      table.tradingAccountId,
      table.brokerTradingDay,
    ),
    check(
      "daily_risk_states_reference_source_check",
      sql`${table.referenceSource} IN ('STARTING_BALANCE', 'EOD_MAX', 'BROKER_DAY_START_BALANCE')`,
    ),
    check("daily_risk_states_rule_snapshot_version_check", sql`${table.ruleSnapshotVersion} >= 1`),
  ],
);

export type DailyRiskState = typeof dailyRiskStates.$inferSelect;
export type NewDailyRiskState = typeof dailyRiskStates.$inferInsert;
