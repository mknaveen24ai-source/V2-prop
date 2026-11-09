import { describe, expect, it } from "vitest";
import {
  CHALLENGE_DAILY_LOSS_RULE_ID,
  CHALLENGE_MAX_DRAWDOWN_RULE_ID,
  challengeFloors,
  dailyReference,
  effectiveHighestClosedBalance,
  evaluateChallengeRisk,
  evaluationFloor,
  riskFloor,
} from "./challenge-risk.js";

describe("Challenge risk domain", () => {
  it("calculates exact daily and trailing floors using Decimal", () => {
    expect(riskFloor("100000", "2")).toBe("98000");
    expect(riskFloor("100000", "4")).toBe("96000");
    expect(riskFloor("110000", "4")).toBe("105600");
  });

  it.each([
    ["98000", "DAILY_LOSS"],
    ["98000.00000001", "NO_BREACH"],
    ["97999.99999999", "DAILY_LOSS"],
  ] as const)("evaluates daily equity %s as %s", (liveEquity, type) => {
    expect(
      evaluateChallengeRisk({
        accountStatus: "ACTIVE",
        liveEquity,
        dailyFloor: "98000",
        trailingFloor: "96000",
        eligibility: "ELIGIBLE",
      }).type,
    ).toBe(type);
  });

  it.each([
    ["105600", "MAX_DRAWDOWN"],
    ["105600.00000001", "NO_BREACH"],
    ["105599.99999999", "MAX_DRAWDOWN"],
  ] as const)("evaluates drawdown equity %s as %s", (liveEquity, type) => {
    expect(
      evaluateChallengeRisk({
        accountStatus: "ACTIVE",
        liveEquity,
        dailyFloor: "100000",
        trailingFloor: "105600",
        eligibility: "ELIGIBLE",
      }).type,
    ).toBe(type);
  });

  it("returns one multiple result containing both canonical rules", () => {
    expect(
      evaluateChallengeRisk({
        accountStatus: "ACTIVE",
        liveEquity: "95000",
        dailyFloor: "98000",
        trailingFloor: "96000",
        eligibility: "ELIGIBLE",
      }),
    ).toEqual({
      type: "MULTIPLE",
      triggeredRuleIds: [CHALLENGE_DAILY_LOSS_RULE_ID, CHALLENGE_MAX_DRAWDOWN_RULE_ID],
    });
  });

  it.each(["STALE_PRICE", "UNRECONCILED_PRICE"] as const)(
    "suspends price-dependent evaluation for %s",
    (eligibility) => {
      expect(
        evaluateChallengeRisk({
          accountStatus: "ACTIVE",
          liveEquity: "1",
          dailyFloor: "98000",
          trailingFloor: "96000",
          eligibility,
        }),
      ).toEqual({ type: "EVALUATION_SUSPENDED", triggeredRuleIds: [], reason: eligibility });
    },
  );

  it("uses the verified equity as the EOD-equity reference, never the closed balance", () => {
    expect(dailyReference("104000", "103000", "EOD_EQUITY")).toBe("103000");
    expect(dailyReference("104000", "105000", "EOD_EQUITY")).toBe("105000");
    expect(dailyReference("103000", "103000", "EOD_EQUITY")).toBe("103000");
    expect(dailyReference("100000", "100000.000000005", "EOD_EQUITY")).toBe("100000.00000001");
  });

  it("keeps the closed balance for the legacy closed-balance basis", () => {
    expect(dailyReference("104000", "105000", "EOD_CLOSED_BALANCE")).toBe("104000");
  });
});

describe("evaluation floors (spec D1 to D3, EF-FLOOR-1..12)", () => {
  const S = "100000";
  it("EF-FLOOR-1: S 100K, R 105K gives a 103000 daily floor", () => {
    expect(evaluationFloor("105000", S, "2")).toBe("103000");
  });
  it("EF-FLOOR-2: H 110K gives a 106000 maximum floor", () => {
    expect(evaluationFloor("110000", S, "4")).toBe("106000");
  });
  it("EF-FLOOR-3: the floor rounds half-up at 8 dp", () => {
    expect(evaluationFloor("100000.123456785", "100000", "2")).toBe("98000.12345679");
    expect(evaluationFloor("100000", "100000.00000075", "2")).toBe("97999.99999999");
    expect(evaluationFloor("100000", "99999.99999975", "2")).toBe("98000.00000001");
  });
  it("EF-FLOOR-4: the floor is not clamped and may sit above S", () => {
    expect(evaluationFloor("110000", S, "2")).toBe("108000");
    expect(Number(evaluationFloor("110000", S, "4"))).toBeGreaterThan(Number(S));
  });
  it("EF-FLOOR-5: equity at the floor breaches and one minor unit above does not", () => {
    const dailyFloor = evaluationFloor("105000", S, "2");
    const input = { accountStatus: "ACTIVE", trailingFloor: "0", eligibility: "ELIGIBLE" } as const;
    expect(evaluateChallengeRisk({ ...input, liveEquity: dailyFloor, dailyFloor }).type).toBe(
      "DAILY_LOSS",
    );
    expect(
      evaluateChallengeRisk({ ...input, liveEquity: "103000.00000001", dailyFloor }).type,
    ).toBe("NO_BREACH");
  });
  it("EF-FLOOR-6: EQUITY challengeFloors uses the original principal for both floors", () => {
    expect(
      challengeFloors({
        mode: "EOD_EQUITY",
        dailyReference: "105000",
        highestClosedBalance: "110000",
        principal: S,
        dailyLossPercent: "2",
        overallLossPercent: "4",
      }),
    ).toEqual({ dailyFloor: "103000", trailingFloor: "106000" });
  });
  it("EF-FLOOR-7: CLOSED challengeFloors keeps the percent-of-reference formula", () => {
    expect(
      challengeFloors({
        mode: "EOD_CLOSED_BALANCE",
        dailyReference: "105000",
        highestClosedBalance: "110000",
        principal: S,
        dailyLossPercent: "2",
        overallLossPercent: "4",
      }),
    ).toEqual({ dailyFloor: riskFloor("105000", "2"), trailingFloor: "105600" });
  });
  it("EF-FLOOR-8: an unsupported mode is rejected", () => {
    expect(() =>
      challengeFloors({
        mode: "EOD_MAX" as never,
        dailyReference: "1",
        highestClosedBalance: "1",
        principal: "1",
        dailyLossPercent: "2",
        overallLossPercent: "4",
      }),
    ).toThrow(RangeError);
  });
  it.each(["0", "-1", "100.00000001"])("EF-FLOOR-9: percent %s is rejected", (percent) => {
    expect(() => evaluationFloor("100000", S, percent)).toThrow(RangeError);
  });
  it("EF-FLOOR-10: the effective highest closed balance is the maximum of hot H and balance", () => {
    expect(effectiveHighestClosedBalance("100000", "101000")).toBe("101000");
    expect(effectiveHighestClosedBalance("110000", "101000")).toBe("110000");
    expect(effectiveHighestClosedBalance("100000", "100000")).toBe("100000");
  });
  it("EF-FLOOR-11: a floating run-up does not raise H (equity never enters the maximum floor)", () => {
    const h = effectiveHighestClosedBalance("100000", "100000");
    expect(evaluationFloor(h, S, "4")).toBe("96000");
  });
  it("EF-FLOOR-12: the trailing floor at H equal to S is S - 0.04S with no lock", () => {
    expect(evaluationFloor("100000", S, "4")).toBe("96000");
    expect(evaluationFloor("100000.00000001", S, "4")).toBe("96000.00000001");
  });
});
