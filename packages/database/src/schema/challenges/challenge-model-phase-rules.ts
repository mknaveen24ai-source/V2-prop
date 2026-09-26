import { sql } from "drizzle-orm";
import { check, integer, numeric, pgTable, unique, uuid } from "drizzle-orm/pg-core";
import { challengeModelRuleVersions } from "./challenge-model-rule-versions.js";

export const challengeModelPhaseRules = pgTable(
  "challenge_model_phase_rules",
  {
    id: uuid("id").primaryKey(),
    ruleVersionId: uuid("rule_version_id")
      .notNull()
      .references(() => challengeModelRuleVersions.id, {
        onDelete: "no action",
        onUpdate: "no action",
      }),
    phaseNumber: integer("phase_number").notNull(),
    profitTargetPercent: numeric("profit_target_percent", {
      precision: 12,
      scale: 8,
      mode: "string",
    }).notNull(),
    minimumTradingDays: integer("minimum_trading_days").default(0).notNull(),
    requiredProfitableDays: integer("required_profitable_days").default(0).notNull(),
    requiredGreenDays: integer("required_green_days").default(0).notNull(),
    qualifyingDayPercent: numeric("qualifying_day_percent", {
      precision: 12,
      scale: 8,
      mode: "string",
    }),
    requiredProfitableWeeks: integer("required_profitable_weeks").default(0).notNull(),
    qualifyingWeekPercent: numeric("qualifying_week_percent", {
      precision: 12,
      scale: 8,
      mode: "string",
    }),
  },
  (table) => [
    unique("challenge_model_phase_rules_version_phase_unique").on(
      table.ruleVersionId,
      table.phaseNumber,
    ),
    check("challenge_model_phase_rules_phase_check", sql`${table.phaseNumber} BETWEEN 1 AND 3`),
    check(
      "challenge_model_phase_rules_target_check",
      sql`${table.profitTargetPercent} > 0 AND ${table.profitTargetPercent} <= 100`,
    ),
    check(
      "challenge_model_phase_rules_counts_check",
      sql`${table.minimumTradingDays} >= 0 AND ${table.requiredProfitableDays} >= 0 AND ${table.requiredGreenDays} >= 0 AND ${table.requiredProfitableWeeks} >= 0`,
    ),
    check(
      "challenge_model_phase_rules_day_pct_check",
      sql`${table.qualifyingDayPercent} IS NULL OR (${table.qualifyingDayPercent} > 0 AND ${table.qualifyingDayPercent} <= 100)`,
    ),
    check(
      "challenge_model_phase_rules_week_pct_check",
      sql`${table.qualifyingWeekPercent} IS NULL OR (${table.qualifyingWeekPercent} > 0 AND ${table.qualifyingWeekPercent} <= 100)`,
    ),
  ],
);

export type ChallengeModelPhaseRule = typeof challengeModelPhaseRules.$inferSelect;
export type NewChallengeModelPhaseRule = typeof challengeModelPhaseRules.$inferInsert;
