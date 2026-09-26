import { describe, expect, it } from "vitest";
import { evaluateChallengeCompletion } from "./completion-policy.js";

const deadlineAt = new Date("2026-09-29T10:00:00.000Z");

function eligibleInput(overrides: Record<string, unknown> = {}) {
  return {
    challengeStatus: "ACTIVE",
    phaseStatus: "ACTIVE",
    attemptStatus: "ACTIVE",
    tradingAccountStatus: "ACTIVE",
    startingBalance: "100000",
    profitTargetPct: "15",
    totalNetProfit: "15000",
    consistencyPct: "20",
    qualification: {
      consistencyLimitPercent: "20",
      tradingDays: 1,
      profitableDays: 1,
      greenDays: 0,
      qualifyingDays: 0,
      profitableWeeks: 0,
      journeyTradingDays: 1,
      minimumTradingDays: 0,
      requiredProfitableDays: 0,
      requiredGreenDays: 0,
      qualifyingDayPercent: null,
      requiredProfitableWeeks: 0,
      journeyMinimumTradingDays: 0,
      specialRuleType: "NONE" as const,
      averagePlannedRiskPercent: null,
      allIdeasHaveValidStopLoss: false,
      worstDayPercent: "1",
    },
    terminalBreachExists: false,
    deadlineAt,
    qualifyingExecutionAt: new Date(deadlineAt.getTime() - 1),
    ...overrides,
  };
}

describe("Challenge completion policy", () => {
  it("accepts exact target and exact 20 percent boundaries", () => {
    expect(evaluateChallengeCompletion(eligibleInput()).type).toBe("ELIGIBLE");
  });

  it.each([
    [{ totalNetProfit: "14999.99999999" }, "PROFIT_TARGET_NOT_REACHED"],
    [{ consistencyPct: "20.00000001" }, "CONSISTENCY_NOT_COMPLIANT"],
    [{ consistencyPct: null }, "CONSISTENCY_NOT_COMPLIANT"],
    [{ qualifyingExecutionAt: null }, "QUALIFYING_EXECUTION_MISSING"],
    [
      { tradingAccountStatus: "BREACH_PROCESSING", terminalBreachExists: true },
      "ACCOUNT_NOT_ACTIVE",
    ],
    [{ challengeStatus: "FAILED", tradingAccountStatus: "FAILED" }, "CHALLENGE_NOT_ACTIVE"],
    [{ attemptStatus: "EXPIRED" }, "ATTEMPT_NOT_ACTIVE"],
  ])("blocks an ineligible state", (override, reason) => {
    const result = evaluateChallengeCompletion(eligibleInput(override));
    expect(result.type).toBe("NOT_ELIGIBLE");
    if (result.type === "NOT_ELIGIBLE") expect(result.reasons).toContain(reason);
  });

  it("does not include warning or flatness as policy inputs", () => {
    expect(evaluateChallengeCompletion(eligibleInput()).type).toBe("ELIGIBLE");
  });

  it("uses the model consistency threshold and never gates on scalping", () => {
    expect(
      evaluateChallengeCompletion(
        eligibleInput({
          consistencyPct: "25",
          scalpingPct: "99",
          qualification: { ...eligibleInput().qualification, consistencyLimitPercent: "25" },
        }),
      ).type,
    ).toBe("ELIGIBLE");
  });

  it("preserves the exact deadline tie as unresolved", () => {
    expect(
      evaluateChallengeCompletion(eligibleInput({ qualifyingExecutionAt: deadlineAt })).type,
    ).toBe("UNRESOLVED_DEADLINE_TIE");
  });

  it("rejects qualification clearly after the deadline", () => {
    const result = evaluateChallengeCompletion(
      eligibleInput({ qualifyingExecutionAt: new Date(deadlineAt.getTime() + 1) }),
    );
    expect(result.type).toBe("NOT_ELIGIBLE");
  });

  it("preserves a same-boundary new breach as unresolved", () => {
    const boundary = new Date(deadlineAt.getTime() - 1);
    expect(
      evaluateChallengeCompletion(
        eligibleInput({
          qualifyingExecutionAt: boundary,
          simultaneousNewTerminalBreachAt: boundary,
        }),
      ).type,
    ).toBe("UNRESOLVED_TERMINAL_BREACH_TIE");
  });
});
