import { sql } from "drizzle-orm";
import { bigint, boolean, check, numeric, pgTable, timestamp, uuid } from "drizzle-orm/pg-core";
import { challengePhaseAttempts } from "../challenges/challenge-phase-attempts.js";

export const challengeScalpingAggregates = pgTable(
  "challenge_scalping_aggregates",
  {
    challengePhaseAttemptId: uuid("challenge_phase_attempt_id")
      .primaryKey()
      .references(() => challengePhaseAttempts.id, {
        onDelete: "no action",
        onUpdate: "no action",
      }),
    scalpingRealizedNetProfit: numeric("scalping_realized_net_profit", {
      precision: 24,
      scale: 8,
      mode: "string",
    })
      .default(sql`0`)
      .notNull(),
    totalNetProfit: numeric("total_net_profit", { precision: 24, scale: 8, mode: "string" })
      .default(sql`0`)
      .notNull(),
    scalpingPct: numeric("scalping_pct", { precision: 12, scale: 8, mode: "string" }),
    completionHold: boolean("completion_hold").default(false).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (table) => [
    check(
      "challenge_scalping_aggregates_percentage_check",
      sql`(${table.totalNetProfit} <= 0 AND ${table.scalpingPct} IS NULL) OR (${table.totalNetProfit} > 0 AND ${table.scalpingPct} IS NOT NULL)`,
    ),
    check("challenge_scalping_aggregates_version_check", sql`${table.version} >= 0`),
  ],
);

export type ChallengeScalpingAggregate = typeof challengeScalpingAggregates.$inferSelect;
export type NewChallengeScalpingAggregate = typeof challengeScalpingAggregates.$inferInsert;
