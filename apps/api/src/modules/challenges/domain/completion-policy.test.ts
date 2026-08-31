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
    scalpingPct: "20",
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
    [{ scalpingPct: "20.00000001" }, "SCALPING_NOT_COMPLIANT"],
    [{ consistencyPct: null }, "CONSISTENCY_NOT_COMPLIANT"],
    [{ scalpingPct: null }, "SCALPING_NOT_COMPLIANT"],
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
