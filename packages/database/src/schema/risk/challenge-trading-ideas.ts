import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { challengePhaseAttempts } from "../challenges/challenge-phase-attempts.js";
import { tradingAccounts } from "../trading/trading-accounts.js";

export const challengeTradingIdeas = pgTable(
  "challenge_trading_ideas",
  {
    id: uuid("id").primaryKey(),
    challengePhaseAttemptId: uuid("challenge_phase_attempt_id")
      .notNull()
      .references(() => challengePhaseAttempts.id, {
        onDelete: "no action",
        onUpdate: "no action",
      }),
    tradingAccountId: uuid("trading_account_id")
      .notNull()
      .references(() => tradingAccounts.id, { onDelete: "no action", onUpdate: "no action" }),
    symbol: text("symbol").notNull(),
    direction: text("direction").notNull(),
    lifecycleNumber: integer("lifecycle_number").notNull(),
    status: text("status").notNull(),
    plannedLoss: numeric("planned_loss", { precision: 24, scale: 8, mode: "string" }).notNull(),
    plannedRiskPercent: numeric("planned_risk_percent", {
      precision: 12,
      scale: 8,
      mode: "string",
    }),
    validStopLoss: boolean("valid_stop_loss").notNull(),
    openExposure: numeric("open_exposure", { precision: 24, scale: 8, mode: "string" }).notNull(),
    openedAt: timestamp("opened_at", { withTimezone: true }).notNull(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("challenge_trading_ideas_active_symbol_direction_unique")
      .on(table.tradingAccountId, table.symbol, table.direction)
      .where(sql`${table.status} = 'ACTIVE'`),
    uniqueIndex("challenge_trading_ideas_lifecycle_unique").on(
      table.tradingAccountId,
      table.symbol,
      table.direction,
      table.lifecycleNumber,
    ),
    index("challenge_trading_ideas_attempt_status_idx").on(
      table.challengePhaseAttemptId,
      table.status,
    ),
    check("challenge_trading_ideas_direction_check", sql`${table.direction} IN ('BUY','SELL')`),
    check("challenge_trading_ideas_status_check", sql`${table.status} IN ('ACTIVE','CLOSED')`),
    check("challenge_trading_ideas_lifecycle_check", sql`${table.lifecycleNumber} >= 1`),
    check("challenge_trading_ideas_planned_loss_check", sql`${table.plannedLoss} >= 0`),
    check(
      "challenge_trading_ideas_risk_check",
      sql`${table.plannedRiskPercent} IS NULL OR ${table.plannedRiskPercent} >= 0`,
    ),
    check("challenge_trading_ideas_exposure_check", sql`${table.openExposure} >= 0`),
    check(
      "challenge_trading_ideas_lifecycle_state_check",
      sql`(${table.status}='ACTIVE' AND ${table.openExposure}>0 AND ${table.closedAt} IS NULL) OR (${table.status}='CLOSED' AND ${table.openExposure}=0 AND ${table.closedAt} IS NOT NULL)`,
    ),
  ],
);

export type ChallengeTradingIdea = typeof challengeTradingIdeas.$inferSelect;
export type NewChallengeTradingIdea = typeof challengeTradingIdeas.$inferInsert;
