import { describe, expect, it } from "vitest";
import {
  precisionScore,
  qualificationReasons,
  type ChallengeQualificationInput,
} from "./challenge-qualification.js";

const precision: ChallengeQualificationInput = {
  reachedProfitTarget: true,
  consistencyPct: "20",
  consistencyLimitPercent: null,
  tradingDays: 8,
  profitableDays: 5,
  greenDays: 0,
  qualifyingDays: 0,
  profitableWeeks: 0,
  journeyTradingDays: 8,
  minimumTradingDays: 8,
  requiredProfitableDays: 5,
  requiredGreenDays: 0,
  qualifyingDayPercent: null,
  requiredProfitableWeeks: 0,
  journeyMinimumTradingDays: 0,
  specialRuleType: "PRECISION_SCORE",
  averagePlannedRiskPercent: "0.75",
  allIdeasHaveValidStopLoss: true,
  worstDayPercent: "-1.5",
  precisionAveragePlannedRiskPercentLimit: "0.75",
  precisionMaxBestDayPercent: "20",
  precisionMaxSingleDayLossPercent: "1.5",
};

describe("model qualification", () => {
  it("requires every Precision component for exactly 100 points", () => {
    expect(precisionScore(precision)).toEqual({
      profitTarget: 40,
      bestDay: 20,
      plannedRisk: 15,
      tradingDays: 10,
      profitableDays: 10,
      worstDay: 5,
      total: 100,
    });
    expect(qualificationReasons(precision)).toEqual([]);
  });
  it.each([
    [{ allIdeasHaveValidStopLoss: false }, 85],
    [{ averagePlannedRiskPercent: "0.75000001" }, 85],
    [{ consistencyPct: "20.00000001" }, 80],
    [{ tradingDays: 7 }, 90],
    [{ profitableDays: 4 }, 90],
    [{ worstDayPercent: "-1.50000001" }, 95],
  ])("fails Precision when one scoring rule fails", (change, score) => {
    const input = { ...precision, ...change };
    expect(precisionScore(input).total).toBe(score);
    expect(qualificationReasons(input)).toContain("PRECISION_SCORE_NOT_100");
  });
  it("enforces phase days, weeks, green, Matrix and journey counts", () => {
    const input = {
      ...precision,
      specialRuleType: "NONE" as const,
      consistencyLimitPercent: "25",
      minimumTradingDays: 10,
      requiredProfitableDays: 6,
      requiredGreenDays: 6,
      requiredProfitableWeeks: 3,
      journeyMinimumTradingDays: 15,
    };
    expect(qualificationReasons(input)).toEqual(
      expect.arrayContaining([
        "MINIMUM_TRADING_DAYS_NOT_MET",
        "PROFITABLE_DAYS_NOT_MET",
        "GREEN_DAYS_NOT_MET",
        "PROFITABLE_WEEKS_NOT_MET",
        "JOURNEY_DAYS_NOT_MET",
      ]),
    );
  });
  it("uses the current administrative Precision thresholds", () => {
    const changed = {
      ...precision,
      consistencyPct: "24",
      averagePlannedRiskPercent: "0.8",
      worstDayPercent: "-1.75",
      precisionMaxBestDayPercent: "25",
      precisionAveragePlannedRiskPercentLimit: "0.8",
      precisionMaxSingleDayLossPercent: "2",
    };
    expect(precisionScore(changed).total).toBe(100);
    expect(precisionScore({ ...changed, precisionMaxBestDayPercent: "20" }).total).toBe(80);
    expect(
      precisionScore({ ...changed, precisionAveragePlannedRiskPercentLimit: "0.75" }).total,
    ).toBe(85);
  });
});
