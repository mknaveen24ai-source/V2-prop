import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  date,
  numeric,
  pgTable,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { challengePhaseAttempts } from "../challenges/challenge-phase-attempts.js";

export const challengeDailyProfit = pgTable(
  "challenge_daily_profit",
  {
    id: uuid("id").primaryKey(),
    challengePhaseAttemptId: uuid("challenge_phase_attempt_id")
      .notNull()
      .references(() => challengePhaseAttempts.id, {
        onDelete: "no action",
        onUpdate: "no action",
      }),
    brokerTradingDay: date("broker_trading_day").notNull(),
    realizedNetPnl: numeric("realized_net_pnl", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
    tradeCount: bigint("trade_count", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (table) => [
    unique("challenge_daily_profit_attempt_broker_day_unique").on(
      table.challengePhaseAttemptId,
      table.brokerTradingDay,
    ),
    check("challenge_daily_profit_trade_count_check", sql`${table.tradeCount} >= 0`),
    check("challenge_daily_profit_version_check", sql`${table.version} >= 0`),
  ],
);

export type ChallengeDailyProfit = typeof challengeDailyProfit.$inferSelect;
export type NewChallengeDailyProfit = typeof challengeDailyProfit.$inferInsert;
