import { describe, expect, it } from "vitest";
import {
  CHALLENGE_DAILY_LOSS_RULE_ID,
  CHALLENGE_MAX_DRAWDOWN_RULE_ID,
  challengeFloorBreach,
  resolveChallengeOutcome,
  type ChallengeOutcomeInput,
} from "./index.js";

// One minor unit is the NUMERIC(24,8) step.
const MINOR = "0.00000001";

/** S = 100000, target = 12% -> 112000. All floors are 8-dp stored values (D-65). */
const base: ChallengeOutcomeInput = {
  equity: "112000",
  dailyFloor: "98000",
  trailingFloor: "96000",
  recordedBreach: false,
  qualificationGatesPass: true,
};

function minus(value: string, units: number): string {
  const [integer = "0", fraction = ""] = value.split(".");
  const scaled = BigInt(integer + fraction.padEnd(8, "0").slice(0, 8)) - BigInt(units);
  const digits = scaled.toString().padStart(9, "0");
  return `${digits.slice(0, -8)}.${digits.slice(-8)}`;
}

describe("rule identifiers", () => {
  it("pins the published risk rule identifiers", () => {
    expect(CHALLENGE_DAILY_LOSS_RULE_ID).toBe("RISK-CH-DL-005");
    expect(CHALLENGE_MAX_DRAWDOWN_RULE_ID).toBe("RISK-CH-MD-007");
  });
});

describe("challengeFloorBreach (equality breaches, exact Decimal)", () => {
  it("uses the NUMERIC(24,8) minor unit", () => {
    expect(minus("98000.00000000", 1)).toBe("97999.99999999");
    expect(MINOR).toBe("0.00000001");
  });

  it.each([
    // [label, equity, dailyFloor, trailingFloor, daily, trailing]
    ["daily: one minor unit above", "98000.00000001", "98000", "90000", false, false],
    ["daily: exactly at the floor", "98000", "98000", "90000", true, false],
    ["daily: one minor unit below", "97999.99999999", "98000", "90000", true, false],
    ["trailing: one minor unit above", "96000.00000001", "90000", "96000", false, false],
    ["trailing: exactly at the floor", "96000", "90000", "96000", false, true],
    ["trailing: one minor unit below", "95999.99999999", "90000", "96000", false, true],
    ["both: one minor unit above both", "98000.00000001", "98000", "98000", false, false],
    ["both: exactly at both", "98000", "98000", "98000", true, true],
    ["both: one minor unit below both", "97999.99999999", "98000", "98000", true, true],
    ["daily floor above trailing floor", "97000", "98000", "96000", true, false],
    ["trailing floor above daily floor", "97000", "96000", "98000", false, true],
    [
      "fractional stored floor, equity equal",
      "98120.98100000",
      "98120.98100000",
      "90000",
      true,
      false,
    ],
    [
      "fractional stored floor, equity one unit above",
      "98120.98100001",
      "98120.98100000",
      "90000",
      false,
      false,
    ],
  ])("%s", (_label, equity, dailyFloor, trailingFloor, dailyBreached, trailingBreached) => {
    const result = challengeFloorBreach({ equity, dailyFloor, trailingFloor });
    expect(result.dailyBreached).toBe(dailyBreached);
    expect(result.trailingBreached).toBe(trailingBreached);
    expect(result.breached).toBe(dailyBreached || trailingBreached);
    expect(result.ruleIds).toEqual([
      ...(dailyBreached ? [CHALLENGE_DAILY_LOSS_RULE_ID] : []),
      ...(trailingBreached ? [CHALLENGE_MAX_DRAWDOWN_RULE_ID] : []),
    ]);
  });

  it("rejects non-canonical decimal input instead of guessing", () => {
    expect(() =>
      challengeFloorBreach({ equity: "1e3", dailyFloor: "98000", trailingFloor: "96000" }),
    ).toThrow(TypeError);
    expect(() =>
      challengeFloorBreach({ equity: "98000", dailyFloor: "NaN", trailingFloor: "96000" }),
    ).toThrow(TypeError);
  });
});

describe("resolveChallengeOutcome: breach wins (D-04 / D-61)", () => {
  // The D3 tie matrix. target equity 112000, minor unit 1e-8.
  it.each([
    [
      "1 same tick: equity == target == daily floor",
      { dailyFloor: "112000" },
      "FLOOR_CONDITION",
      ["RISK-CH-DL-005"],
    ],
    [
      "2 same tick: equity above target, below daily floor",
      { equity: "112500", dailyFloor: "112700" },
      "FLOOR_CONDITION",
      ["RISK-CH-DL-005"],
    ],
    [
      "3 same tick: only the trailing floor is above target",
      { trailingFloor: "112000" },
      "FLOOR_CONDITION",
      ["RISK-CH-MD-007"],
    ],
    [
      "4 same tick: both floors above target",
      { dailyFloor: "112500", trailingFloor: "112500" },
      "FLOOR_CONDITION",
      ["RISK-CH-DL-005", "RISK-CH-MD-007"],
    ],
    ["6 same settlement: flat, breach already recorded", { recordedBreach: true }, "RECORDED", []],
    [
      "6b same settlement: recorded breach and floor condition",
      { recordedBreach: true, dailyFloor: "112000" },
      "RECORDED",
      ["RISK-CH-DL-005"],
    ],
    [
      "7 same settlement: flat, breach condition not yet recorded (one unit above target)",
      { equity: "112000", dailyFloor: "112000.00000001" },
      "FLOOR_CONDITION",
      ["RISK-CH-DL-005"],
    ],
  ] satisfies readonly [string, Partial<ChallengeOutcomeInput>, string, readonly string[]][])(
    "%s -> BREACH",
    (_label, override, source, ruleIds) => {
      expect(resolveChallengeOutcome({ ...base, ...override })).toEqual({
        kind: "BREACH",
        source,
        ruleIds,
      });
    },
  );

  it("breaches even when qualification gates do not pass (floor reached short of target)", () => {
    expect(
      resolveChallengeOutcome({
        ...base,
        equity: "97999.99999999",
        qualificationGatesPass: false,
      }),
    ).toMatchObject({ kind: "BREACH", source: "FLOOR_CONDITION" });
  });

  it("5 one minor unit above the floor at target -> QUALIFY", () => {
    expect(
      resolveChallengeOutcome({
        ...base,
        equity: "112000.00000001",
        dailyFloor: "112000",
      }),
    ).toEqual({ kind: "QUALIFY" });
  });

  it("5b one minor unit above the trailing floor at target -> QUALIFY", () => {
    expect(
      resolveChallengeOutcome({
        ...base,
        equity: "112000.00000001",
        trailingFloor: "112000",
      }),
    ).toEqual({ kind: "QUALIFY" });
  });

  it("10 no breach, below target -> CONTINUE", () => {
    expect(
      resolveChallengeOutcome({
        ...base,
        equity: "111999.99999999",
        qualificationGatesPass: false,
      }),
    ).toEqual({ kind: "CONTINUE" });
  });

  it("11 no breach, target reached and gates pass -> QUALIFY", () => {
    expect(resolveChallengeOutcome(base)).toEqual({ kind: "QUALIFY" });
  });

  it("no breach, target reached but another gate fails -> CONTINUE", () => {
    expect(resolveChallengeOutcome({ ...base, qualificationGatesPass: false })).toEqual({
      kind: "CONTINUE",
    });
  });

  it.each([
    ["8 same batch, target settlement first", ["TARGET_SETTLEMENT", "BREACH_EVIDENCE"]],
    ["9 same batch, breach evidence first", ["BREACH_EVIDENCE", "TARGET_SETTLEMENT"]],
    [
      "9b same batch, breach evidence twice (duplicate delivery)",
      ["BREACH_EVIDENCE", "TARGET_SETTLEMENT", "BREACH_EVIDENCE"],
    ],
  ] as const)("%s -> identical BREACH regardless of evidence order", (_label, order) => {
    // Fold the batch in the given order: the decision is a pure function of the final facts,
    // so the order in which the facts arrived cannot change the outcome.
    let facts: ChallengeOutcomeInput = { ...base, dailyFloor: "98000" };
    for (const evidence of order) {
      facts =
        evidence === "BREACH_EVIDENCE"
          ? { ...facts, equity: "112000", dailyFloor: "112000.00000001" }
          : { ...facts, qualificationGatesPass: true };
    }
    expect(resolveChallengeOutcome(facts)).toEqual({
      kind: "BREACH",
      source: "FLOOR_CONDITION",
      ruleIds: ["RISK-CH-DL-005"],
    });
  });

  it("is deterministic and does not mutate its input", () => {
    const input = Object.freeze({ ...base, dailyFloor: "112000" });
    const first = resolveChallengeOutcome(input);
    expect(resolveChallengeOutcome(input)).toEqual(first);
    expect(input).toEqual({ ...base, dailyFloor: "112000" });
  });
});
