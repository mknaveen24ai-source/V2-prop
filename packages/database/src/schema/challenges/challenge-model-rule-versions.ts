import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
type PropVenturasSpecialRule = "NONE" | "PRECISION_SCORE" | "AXIS_IDEA_RISK";
import { challengeModels } from "./challenge-models.js";

export const CHALLENGE_RULE_VERSION_STATUSES = ["DRAFT", "ACTIVE", "SUPERSEDED"] as const;
export type ChallengeRuleVersionStatus = (typeof CHALLENGE_RULE_VERSION_STATUSES)[number];

export const challengeModelRuleVersions = pgTable(
  "challenge_model_rule_versions",
  {
    id: uuid("id").primaryKey(),
    modelId: uuid("model_id")
      .notNull()
      .references(() => challengeModels.id, { onDelete: "no action", onUpdate: "no action" }),
    ruleVersion: integer("rule_version").notNull(),
    status: text("status").$type<ChallengeRuleVersionStatus>().notNull(),
    effectiveAt: timestamp("effective_at", { withTimezone: true }).notNull(),
    dailyLossPercent: numeric("daily_loss_percent", {
      precision: 12,
      scale: 8,
      mode: "string",
    }).notNull(),
    overallLossPercent: numeric("overall_loss_percent", {
      precision: 12,
      scale: 8,
      mode: "string",
    }).notNull(),
    consistencyPercent: numeric("consistency_percent", { precision: 12, scale: 8, mode: "string" }),
    durationDays: integer("duration_days"),
    journeyMinimumTradingDays: integer("journey_minimum_trading_days").default(0).notNull(),
    specialRuleType: text("special_rule_type").$type<PropVenturasSpecialRule>().notNull(),
    precisionRequiredScore: integer("precision_required_score"),
    precisionAveragePlannedRiskPercent: numeric("precision_average_planned_risk_percent", {
      precision: 12,
      scale: 8,
      mode: "string",
    }),
    precisionMaxBestDayPercent: numeric("precision_max_best_day_percent", {
      precision: 12,
      scale: 8,
      mode: "string",
    }),
    precisionMaxSingleDayLossPercent: numeric("precision_max_single_day_loss_percent", {
      precision: 12,
      scale: 8,
      mode: "string",
    }),
    axisMaxCombinedPlannedRiskPercent: numeric("axis_max_combined_planned_risk_percent", {
      precision: 12,
      scale: 8,
      mode: "string",
    }),
    eaBotsAllowed: boolean("ea_bots_allowed").notNull(),
    scalpingAllowed: boolean("scalping_allowed").notNull(),
    swingAllowed: boolean("swing_allowed").notNull(),
    overnightAllowed: boolean("overnight_allowed").notNull(),
    weekendAllowed: boolean("weekend_allowed").notNull(),
    copyTradingAllowed: boolean("copy_trading_allowed").notNull(),
    maximumOpenPositions: integer("maximum_open_positions"),
    newsProvider: text("news_provider").notNull(),
    newsImpact: text("news_impact").notNull(),
    newsWindowMinutes: integer("news_window_minutes").notNull(),
    newsStrikeLimit: integer("news_strike_limit").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    unique("challenge_model_rule_versions_model_version_unique").on(
      table.modelId,
      table.ruleVersion,
    ),
    uniqueIndex("challenge_model_rule_versions_one_active_idx")
      .on(table.modelId)
      .where(sql`${table.status} = 'ACTIVE'`),
    check("challenge_model_rule_versions_version_check", sql`${table.ruleVersion} >= 1`),
    check(
      "challenge_model_rule_versions_status_check",
      sql`${table.status} IN ('DRAFT', 'ACTIVE', 'SUPERSEDED')`,
    ),
    check(
      "challenge_model_rule_versions_daily_check",
      sql`${table.dailyLossPercent} > 0 AND ${table.dailyLossPercent} <= 100`,
    ),
    check(
      "challenge_model_rule_versions_overall_check",
      sql`${table.overallLossPercent} > 0 AND ${table.overallLossPercent} <= 100`,
    ),
    check(
      "challenge_model_rule_versions_consistency_check",
      sql`${table.consistencyPercent} IS NULL OR (${table.consistencyPercent} > 0 AND ${table.consistencyPercent} <= 100)`,
    ),
    check(
      "challenge_model_rule_versions_duration_check",
      sql`${table.durationDays} IS NULL OR ${table.durationDays} > 0`,
    ),
    check(
      "challenge_model_rule_versions_journey_check",
      sql`${table.journeyMinimumTradingDays} >= 0`,
    ),
    check(
      "challenge_model_rule_versions_special_check",
      sql`${table.specialRuleType} IN ('NONE', 'PRECISION_SCORE', 'AXIS_IDEA_RISK')`,
    ),
    check(
      "challenge_model_rule_versions_special_fields_check",
      sql`(${table.specialRuleType} = 'PRECISION_SCORE' AND ${table.precisionRequiredScore} IS NOT NULL AND ${table.precisionAveragePlannedRiskPercent} IS NOT NULL AND ${table.precisionMaxBestDayPercent} IS NOT NULL AND ${table.precisionMaxSingleDayLossPercent} IS NOT NULL AND ${table.precisionRequiredScore} BETWEEN 1 AND 100 AND ${table.precisionAveragePlannedRiskPercent} > 0 AND ${table.precisionAveragePlannedRiskPercent} <= 100 AND ${table.precisionMaxBestDayPercent} > 0 AND ${table.precisionMaxBestDayPercent} <= 100 AND ${table.precisionMaxSingleDayLossPercent} > 0 AND ${table.precisionMaxSingleDayLossPercent} <= 100 AND ${table.axisMaxCombinedPlannedRiskPercent} IS NULL) OR (${table.specialRuleType} = 'AXIS_IDEA_RISK' AND ${table.axisMaxCombinedPlannedRiskPercent} IS NOT NULL AND ${table.axisMaxCombinedPlannedRiskPercent} > 0 AND ${table.axisMaxCombinedPlannedRiskPercent} <= 100 AND ${table.precisionRequiredScore} IS NULL AND ${table.precisionAveragePlannedRiskPercent} IS NULL AND ${table.precisionMaxBestDayPercent} IS NULL AND ${table.precisionMaxSingleDayLossPercent} IS NULL) OR (${table.specialRuleType} = 'NONE' AND ${table.precisionRequiredScore} IS NULL AND ${table.precisionAveragePlannedRiskPercent} IS NULL AND ${table.precisionMaxBestDayPercent} IS NULL AND ${table.precisionMaxSingleDayLossPercent} IS NULL AND ${table.axisMaxCombinedPlannedRiskPercent} IS NULL)`,
    ),
    check(
      "challenge_model_rule_versions_max_positions_check",
      sql`${table.maximumOpenPositions} IS NULL OR ${table.maximumOpenPositions} > 0`,
    ),
    check(
      "challenge_model_rule_versions_news_check",
      sql`${table.newsProvider} = 'FOREX_FACTORY' AND ${table.newsImpact} = 'HIGH' AND ${table.newsWindowMinutes} > 0 AND ${table.newsStrikeLimit} BETWEEN 1 AND 10`,
    ),
  ],
);

export type ChallengeModelRuleVersion = typeof challengeModelRuleVersions.$inferSelect;
export type NewChallengeModelRuleVersion = typeof challengeModelRuleVersions.$inferInsert;
