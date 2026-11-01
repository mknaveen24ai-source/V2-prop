import { PROP_VENTURAS_MODEL_BY_ID } from "@propfirm/shared/challenge-products";
import { describe, expect, it } from "vitest";
import {
  consistencyWithinLimit,
  qualificationReasons,
  type ChallengeQualificationInput,
} from "./challenge-qualification.js";

// Phase 07 boundary tests: minimum trading days, profitable days, green days, profitable weeks,
// journey days at N-1 / N / N+1, plus the consistency limit and the fail-closed null limit.

const fresh: ChallengeQualificationInput = {
  reachedProfitTarget: true,
  consistencyPct: "35",
  consistencyLimitPercent: "35.00000000",
  tradingDays: 0,
  profitableDays: 0,
  greenDays: 0,
  qualifyingDays: 0,
  profitableWeeks: 0,
  journeyTradingDays: 0,
  minimumTradingDays: 0,
  requiredProfitableDays: 0,
  requiredGreenDays: 0,
  qualifyingDayPercent: null,
  requiredProfitableWeeks: 0,
  journeyMinimumTradingDays: 0,
  specialRuleType: "NONE",
  averagePlannedRiskPercent: null,
  allIdeasHaveValidStopLoss: false,
  worstDayPercent: null,
};

describe("current model: every required day count is zero", () => {
  it("the One-Step catalogue requires no trading, profitable or green days and no profitable weeks", () => {
    const model = PROP_VENTURAS_MODEL_BY_ID.get("PROP_VENTURAS_ONE_STEP");
    expect(model).toBeDefined();
    expect(model?.journeyMinimumTradingDays).toBe(0);
    expect(model?.specialRule).toBe("NONE");
    expect(model?.phases).toHaveLength(1);
    expect(model?.phases[0]).toMatchObject({
      minimumTradingDays: 0,
      requiredProfitableDays: 0,
      requiredGreenDays: 0,
      qualifyingDayPercent: null,
      requiredProfitableWeeks: 0,
      qualifyingWeekPercent: null,
    });
  });

  it("a brand-new account with zero actual days is not blocked by any day count", () => {
    expect(qualificationReasons(fresh)).toEqual([]);
  });
});

describe("day counts at N-1 / N / N+1 (strict less-than fails, equal passes)", () => {
  // Historical models keep their own non-zero counts; required R in {0, 1, 8}.
  const counts = [
    ["minimum trading days", "tradingDays", "minimumTradingDays", "MINIMUM_TRADING_DAYS_NOT_MET"],
    ["profitable days", "profitableDays", "requiredProfitableDays", "PROFITABLE_DAYS_NOT_MET"],
    ["green days", "greenDays", "requiredGreenDays", "GREEN_DAYS_NOT_MET"],
    ["profitable weeks", "profitableWeeks", "requiredProfitableWeeks", "PROFITABLE_WEEKS_NOT_MET"],
    [
      "journey trading days",
      "journeyTradingDays",
      "journeyMinimumTradingDays",
      "JOURNEY_DAYS_NOT_MET",
    ],
  ] as const;

  describe.each(counts)("%s", (_label, actualField, requiredField, reason) => {
    it.each([1, 8])("required %i: N-1 fails with the reason", (required) => {
      const reasons = qualificationReasons({
        ...fresh,
        [requiredField]: required,
        [actualField]: required - 1,
      });
      expect(reasons).toContain(reason);
    });

    it.each([0, 1, 8])("required %i: N passes", (required) => {
      expect(
        qualificationReasons({ ...fresh, [requiredField]: required, [actualField]: required }),
      ).not.toContain(reason);
    });

    it.each([0, 1, 8])("required %i: N+1 passes", (required) => {
      expect(
        qualificationReasons({ ...fresh, [requiredField]: required, [actualField]: required + 1 }),
      ).not.toContain(reason);
    });
  });

  it("each count is independent of the others", () => {
    const reasons = qualificationReasons({
      ...fresh,
      minimumTradingDays: 5,
      tradingDays: 4,
      requiredProfitableDays: 2,
      profitableDays: 2,
    });
    expect(reasons).toEqual(["MINIMUM_TRADING_DAYS_NOT_MET"]);
  });
});

describe("consistency limit (best day at most 35%, inclusive)", () => {
  it.each([
    ["34.99999999", true],
    ["35", true],
    ["35.00000000", true],
    ["35.00000001", false],
    ["35.0000000001", false],
  ] as const)("percentage %s -> compliant %s", (consistencyPct, compliant) => {
    expect(consistencyWithinLimit(consistencyPct, "35.00000000")).toBe(compliant);
    const reasons = qualificationReasons({ ...fresh, consistencyPct });
    expect(reasons.includes("CONSISTENCY_NOT_COMPLIANT")).toBe(!compliant);
  });

  it("the limit '35' and '35.00000000' are identical", () => {
    for (const pct of ["35", "35.00000001"]) {
      expect(
        qualificationReasons({ ...fresh, consistencyPct: pct, consistencyLimitPercent: "35" }),
      ).toEqual(
        qualificationReasons({
          ...fresh,
          consistencyPct: pct,
          consistencyLimitPercent: "35.00000000",
        }),
      );
    }
  });

  it("an unknown percentage never passes", () => {
    expect(qualificationReasons({ ...fresh, consistencyPct: null })).toContain(
      "CONSISTENCY_NOT_COMPLIANT",
    );
  });

  it("a missing limit fails closed with an explicit evidence-incomplete reason, no default %", () => {
    const reasons = qualificationReasons({ ...fresh, consistencyLimitPercent: null });
    expect(reasons).toContain("CONSISTENCY_LIMIT_EVIDENCE_INCOMPLETE");
    // Even a 0% best day is not "compliant" against an unknown limit.
    expect(
      qualificationReasons({ ...fresh, consistencyPct: "0", consistencyLimitPercent: null }),
    ).toContain("CONSISTENCY_LIMIT_EVIDENCE_INCOMPLETE");
  });

  it("a missing limit does not apply to the Precision special rule (no consistency limit there)", () => {
    expect(
      qualificationReasons({
        ...fresh,
        specialRuleType: "PRECISION_SCORE",
        consistencyLimitPercent: null,
      }),
    ).not.toContain("CONSISTENCY_LIMIT_EVIDENCE_INCOMPLETE");
  });
});
