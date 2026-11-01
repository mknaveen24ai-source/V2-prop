import { describe, expect, it } from "vitest";
import {
  CHALLENGE_DAILY_LOSS_RULE_ID,
  CHALLENGE_MAX_DRAWDOWN_RULE_ID,
  dailyReference,
  evaluateChallengeRisk,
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

  it("selects the exact maximum of closed balance and equity (D-01)", () => {
    expect(dailyReference("104000", "103000", "EOD_MAX_BALANCE_EQUITY")).toBe("104000");
    expect(dailyReference("104000", "105000", "EOD_MAX_BALANCE_EQUITY")).toBe("105000");
    expect(dailyReference("103000", "103000", "EOD_MAX_BALANCE_EQUITY")).toBe("103000");
  });

  it("keeps the closed balance for the legacy closed-balance basis", () => {
    expect(dailyReference("104000", "105000", "EOD_CLOSED_BALANCE")).toBe("104000");
  });
});
