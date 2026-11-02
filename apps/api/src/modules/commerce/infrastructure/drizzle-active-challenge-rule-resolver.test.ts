import type { DatabaseClient } from "@propfirm/database";
import { describe, expect, it } from "vitest";
import { DrizzleActiveChallengeRuleResolver } from "./drizzle-active-challenge-rule-resolver.js";

function row(ruleVersion: number) {
  return {
    product_id: "product-1",
    challenge_model_id: "model-1",
    model_code: "PROP_VENTURAS_ONE_STEP",
    model_number: 25,
    model_name: "Prop Venturas One-Step",
    challenge_type: "ONE_STEP",
    model_rule_version_id: `rule-${ruleVersion}`,
    rule_version: ruleVersion,
    daily_loss_percent: "2.00000000",
    overall_loss_percent: "4.00000000",
    consistency_percent: "35.00000000",
    duration_days: null,
    journey_minimum_trading_days: 0,
    special_rule_type: "NONE",
    precision_required_score: null,
    precision_average_planned_risk_percent: null,
    precision_max_best_day_percent: null,
    precision_max_single_day_loss_percent: null,
    axis_max_combined_planned_risk_percent: null,
    ea_bots_allowed: true,
    scalping_allowed: true,
    swing_allowed: true,
    overnight_allowed: true,
    weekend_allowed: true,
    copy_trading_allowed: true,
    maximum_open_positions: null,
    news_provider: "FOREX_FACTORY",
    news_impact: "HIGH",
    news_window_minutes: 3,
    news_strike_limit: 2,
    phases: [
      {
        phaseNumber: 1,
        profitTargetPercent: "12.00000000",
        minimumTradingDays: 0,
        requiredProfitableDays: 0,
        requiredGreenDays: 0,
        qualifyingDayPercent: null,
        requiredProfitableWeeks: 0,
        qualifyingWeekPercent: null,
      },
    ],
  };
}

function resolverFor(ruleVersion: number) {
  const database = {
    query: () => Promise.resolve({ rows: [row(ruleVersion)], rowCount: 1 }),
  } as unknown as DatabaseClient;
  return new DrizzleActiveChallengeRuleResolver(database);
}

describe("DrizzleActiveChallengeRuleResolver daily reference mode (BR-D01, D-62)", () => {
  it.each([
    [3, "EOD_CLOSED_BALANCE"],
    [4, "EOD_MAX_BALANCE_EQUITY"],
    [5, "EOD_MAX_BALANCE_EQUITY"],
  ] as const)("rule version %i is sold with %s", async (ruleVersion, mode) => {
    const result = await resolverFor(ruleVersion).current("product-1");
    expect(result.ruleSnapshotVersion).toBe(ruleVersion);
    expect(result.ruleSnapshot).toMatchObject({
      ruleVersion,
      dailyReferenceMode: mode,
      dailyLossPercent: "2.00000000",
      overallLossPercent: "4.00000000",
      maxDrawdownLock: false,
      brokerTimeZone: "UTC",
    });
  });
});
