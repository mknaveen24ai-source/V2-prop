import { PROP_VENTURAS_MODEL_BY_ID } from "@propfirm/shared/challenge-products";
import { describe, expect, it } from "vitest";
import { consistencyWithinLimit } from "./challenge-qualification.js";
import {
  completionConsistencyPct,
  completionRequiredProfit,
  completionTargetEquity,
  completionTargetReached,
  evaluateChallengeCompletion,
  qualifyingExecutionAt,
  type ChallengeCompletionPolicyInput,
} from "./completion-policy.js";

// Phase 07 boundary tests: profit target and consistency. One minor unit is the NUMERIC(24,8)
// step, 0.00000001. Every row states its expectation explicitly (no conditionals in callbacks).

const LIMIT = "35.00000000";
const at = (second: number) => new Date(Date.UTC(2026, 9, 1, 10, 0, second));

function input(
  overrides: Partial<ChallengeCompletionPolicyInput> = {},
): ChallengeCompletionPolicyInput {
  return {
    challengeStatus: "ACTIVE",
    phaseStatus: "ACTIVE",
    attemptStatus: "ACTIVE",
    tradingAccountStatus: "ACTIVE",
    startingBalance: "100000",
    equity: "112000",
    settledBalance: "112000",
    profitTargetPct: "12",
    totalNetProfit: "12000",
    consistencyPct: "35",
    openPositionCount: "0",
    pendingOrderCount: "0",
    qualification: {
      consistencyLimitPercent: LIMIT,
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
    },
    terminalBreachExists: false,
    riskFloors: { dailyFloor: "98000.00000000", trailingFloor: "96000.00000000" },
    deadlineAt: null,
    qualifyingExecutionAt: at(0),
    ...overrides,
  };
}

describe("profit target boundary (12% of the starting balance, equity compared inclusively)", () => {
  it("the catalogue target is 12% and the evaluation duration is unlimited", () => {
    const model = PROP_VENTURAS_MODEL_BY_ID.get("PROP_VENTURAS_ONE_STEP");
    expect(model?.phases[0]?.profitTargetPercent).toBe("12.00000000");
    expect(model?.durationDays).toBeNull();
    expect(model?.consistencyPercent).toBe(LIMIT);
  });

  it.each([
    ["10000", "1200"],
    ["25000", "3000"],
    ["50000", "6000"],
    ["100000", "12000"],
    ["200000", "24000"],
  ])("account %s: required profit %s", (size, required) => {
    expect(completionRequiredProfit(size, "12")).toBe(required);
    expect(completionRequiredProfit(size, "12.00000000")).toBe(required);
  });

  describe.each([
    ["10000", "11200"],
    ["25000", "28000"],
    ["50000", "56000"],
    ["100000", "112000"],
    ["200000", "224000"],
  ])("account %s, target equity %s", (size, targetEquity) => {
    it("target equity is start + start x 12 / 100", () => {
      expect(completionTargetEquity(size, completionRequiredProfit(size, "12"))).toBe(targetEquity);
    });

    it.each([
      ["one minor unit below the target", -1, false, "PROFIT_TARGET_NOT_REACHED"],
      ["exactly at the target", 0, true, undefined],
      ["one minor unit above the target", 1, true, undefined],
    ] as const)("%s", (_label, unitOffset, reached, reason) => {
      const [integer = "0"] = targetEquity.split(".");
      // equity = target + unitOffset x 1e-8, built from integers (no float arithmetic)
      const scaled = BigInt(integer) * 100000000n + BigInt(unitOffset);
      const equity = `${(scaled / 100000000n).toString()}.${(scaled % 100000000n).toString().padStart(8, "0")}`;
      expect(completionTargetReached(equity, targetEquity)).toBe(reached);
      const result = evaluateChallengeCompletion(
        input({
          startingBalance: size,
          equity,
          settledBalance: equity,
          // floors are far below any target here: only the target comparison is under test
          riskFloors: { dailyFloor: "1.00000000", trailingFloor: "1.00000000" },
        }),
      );
      if (reached) {
        expect(result.type).toBe("ELIGIBLE");
      } else {
        expect(result.type).toBe("NOT_ELIGIBLE");
        expect(result.type === "NOT_ELIGIBLE" ? result.reasons : []).toContain(reason);
      }
    });
  });

  it("compares equity, never realized net profit (the target is an equity target)", () => {
    expect(
      evaluateChallengeCompletion(input({ equity: "111999.99999999", totalNetProfit: "99999" }))
        .type,
    ).toBe("NOT_ELIGIBLE");
    expect(
      evaluateChallengeCompletion(input({ equity: "112000", totalNetProfit: "12000.00000001" }))
        .type,
    ).toBe("ELIGIBLE");
  });
});

describe("qualifyingExecutionAt boundary (running net realized P&L reaches the required profit)", () => {
  const required = "12000";

  it.each([
    ["exactly the required profit in one close", [["12000", 1]], 1],
    ["one minor unit short", [["11999.99999999", 1]], null],
    ["one minor unit over", [["12000.00000001", 1]], 1],
    [
      "two closes reaching it on the second",
      [
        ["6000", 1],
        ["6000", 2],
      ],
      2,
    ],
    [
      "two closes one minor unit short",
      [
        ["6000", 1],
        ["5999.99999999", 2],
      ],
      null,
    ],
    [
      "reached then a one-unit loss drops below",
      [
        ["12000", 1],
        ["-0.00000001", 2],
      ],
      null,
    ],
    [
      "reached, dropped one unit, then re-reached: the last crossing wins",
      [
        ["12000", 1],
        ["-0.00000001", 2],
        ["0.00000001", 3],
      ],
      3,
    ],
    ["no closes at all", [], null],
  ] as const)("%s", (_label, closes, expectedSecond) => {
    const realizations = closes.map(([netRealizedPnl, second]) => ({
      netRealizedPnl,
      executedAt: at(second),
    }));
    expect(qualifyingExecutionAt(realizations, required)).toEqual(
      expectedSecond === null ? null : at(expectedSecond),
    );
  });
});

describe("consistency boundary (best day / total net profit x 100, at most 35% inclusive)", () => {
  // The decision is made on the unrounded ratio built from the AMOUNTS. A one-minor-unit change
  // in an amount moves the percentage by about 1e-10, far below the 8-dp scale the Engine stores
  // for display, so the rows perturb the amounts and assert the unrounded percentage string.
  it.each([
    ["exactly 35%", "3500", "10000", "35", true],
    ["best day one minor unit over", "3500.00000001", "10000", "35.0000000001", false],
    ["best day one minor unit under", "3499.99999999", "10000", "34.9999999999", true],
    [
      "total one minor unit under",
      "3500",
      "9999.99999999",
      "35.000000000035000000000035000000000035000000000035000000000035",
      false,
    ],
    [
      "total one minor unit over",
      "3500",
      "10000.00000001",
      "34.999999999965000000000034999999999965000000000034999999999965",
      true,
    ],
    ["both amounts nudged, still exactly 35%", "3500.00000007", "10000.0000002", "35", true],
    [
      "both amounts nudged, a hair over 35%",
      "3500.00000007",
      "10000.00000019",
      "35.000000000034999999999335000000012634999999759935000004561235",
      false,
    ],
    ["no best day", "0", "5000", "0", true],
    ["a single trade is 100%", "5000", "5000", "100", false],
  ] as const)("%s", (_label, highest, total, percent, compliant) => {
    expect(completionConsistencyPct(highest, total)).toBe(percent);
    expect(consistencyWithinLimit(percent, LIMIT)).toBe(compliant);
  });

  it("is undefined (fail closed) when the total net profit is zero or negative", () => {
    expect(completionConsistencyPct("100", "0")).toBeNull();
    expect(completionConsistencyPct("100", "-1")).toBeNull();
    expect(completionConsistencyPct("100", "-0.00000001")).toBeNull();
  });

  it("pins the decimal precision of the settled formula (64 significant digits)", () => {
    expect(completionConsistencyPct("1", "3")).toBe(`33.${"3".repeat(62)}`);
  });

  it.each([
    ["exactly 35%", "3500", "10000", "ELIGIBLE", undefined],
    [
      "best day one minor unit over",
      "3500.00000001",
      "10000",
      "NOT_ELIGIBLE",
      "CONSISTENCY_NOT_COMPLIANT",
    ],
    ["best day one minor unit under", "3499.99999999", "10000", "ELIGIBLE", undefined],
    [
      "total one minor unit under",
      "3500",
      "9999.99999999",
      "NOT_ELIGIBLE",
      "CONSISTENCY_NOT_COMPLIANT",
    ],
    ["total one minor unit over", "3500", "10000.00000001", "ELIGIBLE", undefined],
  ] as const)(
    "%s decides the completion from the amounts",
    (_label, highest, total, type, reason) => {
      const result = evaluateChallengeCompletion(
        input({
          totalNetProfit: total,
          consistencyPct: completionConsistencyPct(highest, total),
        }),
      );
      expect(result.type).toBe(type);
      if (reason !== undefined) {
        expect(result.type === "NOT_ELIGIBLE" ? result.reasons : []).toContain(reason);
      }
    },
  );
});

describe("qualification is required: omitting it can never drop the 35% check", () => {
  it("the input type requires `qualification`", () => {
    // @ts-expect-error `qualification` is mandatory (compile-time fail closed)
    const missing: ChallengeCompletionPolicyInput = { ...input(), qualification: undefined };
    expect(missing).toBeDefined();
  });

  it("at runtime an omitted qualification is never ELIGIBLE", () => {
    const withoutQualification = { ...input({ consistencyPct: "99" }) } as Record<string, unknown>;
    delete withoutQualification["qualification"];
    let outcome: string;
    try {
      outcome = evaluateChallengeCompletion(
        withoutQualification as unknown as ChallengeCompletionPolicyInput,
      ).type;
    } catch {
      outcome = "THROWN";
    }
    expect(outcome).not.toBe("ELIGIBLE");
  });
});
