import { describe, expect, it } from "vitest";
import { completionSettlementAt, evaluateChallengeCompletion } from "./completion-policy.js";

const deadlineAt = new Date("2026-09-29T10:00:00.000Z");

function eligibleInput(overrides: Record<string, unknown> = {}) {
  return {
    challengeStatus: "ACTIVE",
    phaseStatus: "ACTIVE",
    attemptStatus: "ACTIVE",
    tradingAccountStatus: "ACTIVE",
    startingBalance: "100000",
    equity: "112000",
    profitTargetPct: "12",
    totalNetProfit: "12000",
    consistencyPct: "35",
    openPositionCount: "0",
    pendingOrderCount: "0",
    qualification: {
      consistencyLimitPercent: "35",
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
  it.each([31, 90, 365])("qualifies an unlimited evaluation after %i days", (days) => {
    expect(
      evaluateChallengeCompletion(
        eligibleInput({
          deadlineAt: null,
          qualifyingExecutionAt: new Date(Date.UTC(2026, 0, 1) + days * 86400000),
        }),
      ).type,
    ).toBe("ELIGIBLE");
  });

  it("keeps risk failure authoritative without a duration deadline", () => {
    expect(
      evaluateChallengeCompletion(eligibleInput({ deadlineAt: null, terminalBreachExists: true }))
        .type,
    ).toBe("NOT_ELIGIBLE");
  });

  it("accepts exact equity target and exact 35 percent boundaries", () => {
    expect(evaluateChallengeCompletion(eligibleInput()).type).toBe("ELIGIBLE");
  });

  it.each(["111999.99999999", "112000", "112000.00000001"])(
    "enforces the exact equity target at %s",
    (equity) => {
      const result = evaluateChallengeCompletion(eligibleInput({ equity }));
      expect(result.type).toBe(equity === "111999.99999999" ? "NOT_ELIGIBLE" : "ELIGIBLE");
      expect(result.requiredProfit).toBe("12000");
    },
  );
  it.each(["34.99999999", "35.00000000", "35.00000001", "50"])(
    "enforces 35%% best-day consistency at %s without rounding",
    (consistencyPct) => {
      expect(evaluateChallengeCompletion(eligibleInput({ consistencyPct })).type).toBe(
        consistencyPct === "35.00000001" || consistencyPct === "50" ? "NOT_ELIGIBLE" : "ELIGIBLE",
      );
    },
  );

  it.each([
    [{ equity: "111999.99999999" }, "PROFIT_TARGET_NOT_REACHED"],
    [{ consistencyPct: "35.00000001" }, "CONSISTENCY_NOT_COMPLIANT"],
    [{ consistencyPct: null }, "CONSISTENCY_NOT_COMPLIANT"],
    [{ totalNetProfit: "0" }, "CONSISTENCY_NOT_COMPLIANT"],
    [{ totalNetProfit: "-1" }, "CONSISTENCY_NOT_COMPLIANT"],
    [{ terminalBreachExists: true }, "TERMINAL_BREACH_EXISTS"],
    [{ openPositionCount: "1" }, "OPEN_POSITIONS_REMAIN"],
    [{ pendingOrderCount: "1" }, "PENDING_ORDERS_REMAIN"],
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

  it("uses equity rather than realized net profit as target authority", () => {
    expect(evaluateChallengeCompletion(eligibleInput({ totalNetProfit: "10000" })).type).toBe(
      "ELIGIBLE",
    );
    expect(
      evaluateChallengeCompletion(eligibleInput({ equity: "111999", totalNetProfit: "13000" }))
        .type,
    ).toBe("NOT_ELIGIBLE");
  });

  it.each(["112000.00000001", "112000.00000002"])(
    "does not round a fractional equity target at %s",
    (equity) => {
      const result = evaluateChallengeCompletion(
        eligibleInput({ startingBalance: "100000.00000001", equity }),
      );
      expect(result.requiredProfit).toBe("12000.0000000012");
      expect(result.type).toBe(equity === "112000.00000001" ? "NOT_ELIGIBLE" : "ELIGIBLE");
    },
  );

  it("retains settlement provenance even when realized profit has not crossed the target", () => {
    const executionAt = new Date(deadlineAt.getTime() - 1);
    expect(
      completionSettlementAt([{ netRealizedPnl: "10000", executedAt: executionAt }], "12000"),
    ).toEqual(executionAt);
    expect(completionSettlementAt([], "12000")).toBeNull();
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

  it.each([
    { consistencyPct: "35.00000001" },
    { terminalBreachExists: true },
    { openPositionCount: "1" },
    { pendingOrderCount: "1" },
  ])("returns NOT_ELIGIBLE for a failed gate even at a deadline tie", (override) => {
    expect(
      evaluateChallengeCompletion(eligibleInput({ ...override, qualifyingExecutionAt: deadlineAt }))
        .type,
    ).toBe("NOT_ELIGIBLE");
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
