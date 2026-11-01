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
    riskFloors: { dailyFloor: "98000.00000000", trailingFloor: "96000.00000000" },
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

  it("has no unresolved terminal-breach tie: breach wins (D-04)", () => {
    const boundary = new Date(deadlineAt.getTime() - 1);
    const result = evaluateChallengeCompletion(
      eligibleInput({
        qualifyingExecutionAt: boundary,
        riskFloors: { dailyFloor: "112000.00000000", trailingFloor: "96000.00000000" },
      }),
    );
    expect(result.type).toBe("NOT_ELIGIBLE");
    expect(result.type).not.toBe("UNRESOLVED_TERMINAL_BREACH_TIE");
  });
});

/**
 * FI-02 tie matrix (D-04 breach wins, D-61 enforced in the API too). Starting balance 100000,
 * 12% target -> 112000. Floors are the stored 8-dp values. One minor unit is 0.00000001.
 */
describe("Challenge completion policy: breach wins ties", () => {
  const reasonsOf = (result: ReturnType<typeof evaluateChallengeCompletion>) =>
    result.type === "NOT_ELIGIBLE" ? result.reasons : [];

  describe("same settlement (flat account, target reached)", () => {
    it.each([
      ["equity == target == daily floor", "112000", "112000.00000000", "96000.00000000"],
      ["equity == target == trailing floor", "112000", "98000.00000000", "112000.00000000"],
      ["equity == target == both floors", "112000", "112000.00000000", "112000.00000000"],
      ["equity above target, below daily floor", "112500", "112700.00000000", "96000.00000000"],
      ["equity above target, below trailing floor", "112500", "98000.00000000", "112700.00000000"],
      ["target + 1e-8, daily floor + 2e-8", "112000.00000001", "112000.00000002", "96000.00000000"],
      [
        "equity == daily floor at target + 1e-8",
        "112000.00000001",
        "112000.00000001",
        "96000.00000000",
      ],
    ])("%s -> NOT_ELIGIBLE (BREACH_WINS)", (_label, equity, dailyFloor, trailingFloor) => {
      const result = evaluateChallengeCompletion(
        eligibleInput({
          equity,
          settledBalance: equity,
          riskFloors: { dailyFloor, trailingFloor },
        }),
      );
      expect(result.type).toBe("NOT_ELIGIBLE");
      expect(reasonsOf(result)).toContain("BREACH_WINS");
    });

    it.each([
      ["daily floor 1e-8 below equity", "112000.00000001", "112000.00000000", "96000.00000000"],
      ["trailing floor 1e-8 below equity", "112000.00000001", "98000.00000000", "112000.00000000"],
      ["floors far below target", "112000.00000000", "98000.00000000", "96000.00000000"],
    ])("%s -> ELIGIBLE (no floor reached)", (_label, equity, dailyFloor, trailingFloor) => {
      const result = evaluateChallengeCompletion(
        eligibleInput({
          equity,
          settledBalance: equity,
          riskFloors: { dailyFloor, trailingFloor },
        }),
      );
      expect(result.type).toBe("ELIGIBLE");
    });

    it("reports a recorded breach as TERMINAL_BREACH_EXISTS, not BREACH_WINS", () => {
      const result = evaluateChallengeCompletion(eligibleInput({ terminalBreachExists: true }));
      expect(reasonsOf(result)).toContain("TERMINAL_BREACH_EXISTS");
      expect(reasonsOf(result)).not.toContain("BREACH_WINS");
    });

    it("a recorded breach and a floor condition together stay NOT_ELIGIBLE", () => {
      const result = evaluateChallengeCompletion(
        eligibleInput({
          terminalBreachExists: true,
          riskFloors: { dailyFloor: "112000.00000000", trailingFloor: "96000.00000000" },
        }),
      );
      expect(result.type).toBe("NOT_ELIGIBLE");
      expect(reasonsOf(result)).toContain("TERMINAL_BREACH_EXISTS");
    });
  });

  describe("same tick (floating equity, positions still open)", () => {
    it.each([
      ["equity == target == daily floor", "112000", "112000.00000000", "96000.00000000"],
      ["equity above target, below trailing floor", "112500", "98000.00000000", "112700.00000000"],
    ])("%s -> never eligible; breach reported", (_label, equity, dailyFloor, trailingFloor) => {
      const result = evaluateChallengeCompletion(
        eligibleInput({
          equity,
          openPositionCount: "1",
          riskFloors: { dailyFloor, trailingFloor },
        }),
      );
      expect(result.type).toBe("NOT_ELIGIBLE");
      expect(reasonsOf(result)).toEqual(
        expect.arrayContaining(["OPEN_POSITIONS_REMAIN", "BREACH_WINS"]),
      );
    });
  });

  describe("floor reached short of the target", () => {
    it.each(["97999.99999999", "98000"])("equity %s -> refused with BREACH_WINS", (equity) => {
      const result = evaluateChallengeCompletion(
        eligibleInput({ equity, settledBalance: equity, totalNetProfit: "-2000" }),
      );
      expect(result.type).toBe("NOT_ELIGIBLE");
      expect(reasonsOf(result)).toEqual(
        expect.arrayContaining(["PROFIT_TARGET_NOT_REACHED", "BREACH_WINS"]),
      );
    });
  });

  describe("same batch (order of evidence cannot change the outcome)", () => {
    const targetFacts = { equity: "112000", settledBalance: "112000" } as const;
    const breachFacts = {
      riskFloors: { dailyFloor: "112000.00000001", trailingFloor: "96000.00000000" },
    } as const;

    it.each([
      ["target settlement first, then floor evidence", [targetFacts, breachFacts]],
      ["floor evidence first, then target settlement", [breachFacts, targetFacts]],
      [
        "floor evidence delivered twice (duplicate trigger)",
        [breachFacts, targetFacts, breachFacts],
      ],
    ] as const)("%s -> NOT_ELIGIBLE with BREACH_WINS", (_label, order) => {
      let facts: Record<string, unknown> = {};
      for (const step of order) facts = { ...facts, ...step };
      const first = evaluateChallengeCompletion(eligibleInput(facts));
      const replay = evaluateChallengeCompletion(eligibleInput(facts));
      expect(first.type).toBe("NOT_ELIGIBLE");
      expect(reasonsOf(first)).toContain("BREACH_WINS");
      expect(replay).toEqual(first);
    });
  });

  describe("fail closed when the consistency limit is missing from the snapshot", () => {
    it.each(["0", "35", "99"])(
      "consistency %s%% never passes without a limit",
      (consistencyPct) => {
        const result = evaluateChallengeCompletion(
          eligibleInput({
            consistencyPct,
            qualification: { ...eligibleInput().qualification, consistencyLimitPercent: null },
          }),
        );
        expect(result.type).toBe("NOT_ELIGIBLE");
        expect(reasonsOf(result)).toContain("CONSISTENCY_LIMIT_EVIDENCE_INCOMPLETE");
      },
    );
  });

  describe("fail closed when the durable risk state is unavailable", () => {
    it("never qualifies without floors and says why", () => {
      const result = evaluateChallengeCompletion(eligibleInput({ riskFloors: null }));
      expect(result.type).toBe("NOT_ELIGIBLE");
      expect(reasonsOf(result)).toEqual(["RISK_STATE_UNAVAILABLE"]);
    });

    it("rejects a malformed stored floor instead of qualifying", () => {
      expect(() =>
        evaluateChallengeCompletion(
          eligibleInput({ riskFloors: { dailyFloor: "NaN", trailingFloor: "96000.00000000" } }),
        ),
      ).toThrow(TypeError);
    });
  });

  it("keeps the historical deadline tie unresolved (unreachable for unlimited v3 models)", () => {
    expect(
      evaluateChallengeCompletion(eligibleInput({ qualifyingExecutionAt: deadlineAt })).type,
    ).toBe("UNRESOLVED_DEADLINE_TIE");
  });

  it("a floor condition beats the historical deadline tie", () => {
    const result = evaluateChallengeCompletion(
      eligibleInput({
        qualifyingExecutionAt: deadlineAt,
        riskFloors: { dailyFloor: "112000.00000000", trailingFloor: "96000.00000000" },
      }),
    );
    expect(result.type).toBe("NOT_ELIGIBLE");
  });
});
