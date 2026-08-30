import { sql } from "drizzle-orm";
import { bigint, check, numeric, pgTable, timestamp, uuid } from "drizzle-orm/pg-core";
import { challengePhaseAttempts } from "../challenges/challenge-phase-attempts.js";

export const challengeProfitAggregates = pgTable(
  "challenge_profit_aggregates",
  {
    challengePhaseAttemptId: uuid("challenge_phase_attempt_id")
      .primaryKey()
      .references(() => challengePhaseAttempts.id, {
        onDelete: "no action",
        onUpdate: "no action",
      }),
    totalNetProfit: numeric("total_net_profit", { precision: 24, scale: 8, mode: "string" })
      .default(sql`0`)
      .notNull(),
    highestProfitableDay: numeric("highest_profitable_day", {
      precision: 24,
      scale: 8,
      mode: "string",
    })
      .default(sql`0`)
      .notNull(),
    consistencyPct: numeric("consistency_pct", { precision: 12, scale: 8, mode: "string" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (table) => [
    check(
      "challenge_profit_aggregates_highest_profitable_day_check",
      sql`${table.highestProfitableDay} >= 0`,
    ),
    check(
      "challenge_profit_aggregates_consistency_check",
      sql`(${table.totalNetProfit} <= 0 AND ${table.consistencyPct} IS NULL) OR (${table.totalNetProfit} > 0 AND ${table.consistencyPct} IS NOT NULL AND ${table.consistencyPct} >= 0)`,
    ),
    check("challenge_profit_aggregates_version_check", sql`${table.version} >= 0`),
  ],
);

export type ChallengeProfitAggregate = typeof challengeProfitAggregates.$inferSelect;
export type NewChallengeProfitAggregate = typeof challengeProfitAggregates.$inferInsert;
