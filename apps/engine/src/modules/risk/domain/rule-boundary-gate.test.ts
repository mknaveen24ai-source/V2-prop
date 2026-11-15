import {
  DAILY_REFERENCE_MODES,
  PROP_VENTURAS_ACCOUNT_SIZES,
  PROP_VENTURAS_MODELS,
} from "@propfirm/shared/challenge-products";
import { decimalFromString, decimalToString } from "@propfirm/shared/decimal";
import { describe, expect, it } from "vitest";
import {
  challengeFloors,
  dailyReference,
  effectiveHighestClosedBalance,
  evaluateChallengeRisk,
} from "./challenge-risk.js";

/**
 * ENG-GATE rule-boundary gate for the current evaluation model (D-73 D1 to D3, D-65).
 * - D2: daily floor = R - 2% of the original phase principal S, R the verified 00:00 UTC equity.
 * - D3: maximum floor = H - 4% of S, H the highest committed closed balance, no lock at S.
 * - D-65: reference and floors are half-up 8 dp values; live equity is compared against them.
 * The comparison is inclusive (`equity <= floor` breaches, challenge-risk.ts:70-71).
 * Each row has three ticks, one minor unit (1e-8) apart: inside the limit, at it, and past it.
 * Every expected floor below is a literal worked from D2/D3, not recomputed by the code under test.
 */
const MINOR_UNIT = decimalFromString("0.00000001");
const EQUITY = DAILY_REFERENCE_MODES.EQUITY;

function inside(floor: string): string {
  return decimalToString(decimalFromString(floor).plus(MINOR_UNIT));
}
function past(floor: string): string {
  return decimalToString(decimalFromString(floor).minus(MINOR_UNIT));
}
function evaluate(equity: string, dailyFloor: string, trailingFloor: string) {
  return evaluateChallengeRisk({
    accountStatus: "ACTIVE",
    liveEquity: equity,
    dailyFloor,
    trailingFloor,
    eligibility: "ELIGIBLE",
  }).type;
}

const PLAN_PHASES = PROP_VENTURAS_MODELS.flatMap((model) =>
  model.phases.map((phase) => ({ model, phaseNumber: phase.phaseNumber })),
);

describe("ENG-GATE: the D-73 plans carry the approved 2% daily and 4% maximum rule", () => {
  it.each(
    PLAN_PHASES.map(({ model, phaseNumber }) => [model.modelId, phaseNumber, model] as const),
  )(
    "%s phase %i uses the EOD equity reference with 2%% daily and 4%% maximum",
    (_id, _phase, model) => {
      expect(model.dailyReferenceMode).toBe(EQUITY);
      expect(model.dailyLossPercent).toBe("2.00000000");
      expect(model.overallLossPercent).toBe("4.00000000");
    },
  );
  it("sells exactly the five approved account sizes", () => {
    expect(PROP_VENTURAS_ACCOUNT_SIZES).toEqual([
      "10000.00000000",
      "25000.00000000",
      "50000.00000000",
      "100000.00000000",
      "200000.00000000",
    ]);
  });
});

/** size S, reference R, expected daily floor R - 0.02 S (literal). */
const DAILY_ROWS = [
  // R = S: the first day of a phase.
  ["10000.00000000", "10000", "9800"],
  ["25000.00000000", "25000", "24500"],
  ["50000.00000000", "50000", "49000"],
  ["100000.00000000", "100000", "98000"],
  ["200000.00000000", "200000", "196000"],
  // R above S after a profitable day: the floor follows R, not S, and is never clamped to S.
  ["10000.00000000", "10512.34567891", "10312.34567891"],
  ["25000.00000000", "26000.00000001", "25500.00000001"],
  ["50000.00000000", "49999.99999999", "48999.99999999"],
  ["100000.00000000", "103456.78901234", "101456.78901234"],
  ["200000.00000000", "190000.12345678", "186000.12345678"],
] as const;

describe("ENG-GATE challenge daily loss (EQUITY, D2) per plan and size", () => {
  const rows = PLAN_PHASES.flatMap(({ model, phaseNumber }) =>
    DAILY_ROWS.map(
      ([size, reference, floor]) =>
        [model.modelId, phaseNumber, size, reference, floor, model] as const,
    ),
  );
  it.each(rows)(
    "%s phase %i size %s: reference %s gives daily floor %s; inside, at and past",
    (_id, _phase, size, reference, floor, model) => {
      // H = R keeps the maximum floor (R - 0.04 S) below the daily floor, so only D2 can fire.
      const floors = challengeFloors({
        mode: EQUITY,
        dailyReference: reference,
        highestClosedBalance: reference,
        principal: size,
        dailyLossPercent: model.dailyLossPercent,
        overallLossPercent: model.overallLossPercent,
      });
      expect(decimalFromString(floors.dailyFloor).equals(floor)).toBe(true);
      expect(evaluate(inside(floor), floors.dailyFloor, floors.trailingFloor)).toBe("NO_BREACH");
      expect(evaluate(floor, floors.dailyFloor, floors.trailingFloor)).toBe("DAILY_LOSS");
      expect(evaluate(past(floor), floors.dailyFloor, floors.trailingFloor)).toBe("DAILY_LOSS");
    },
  );

  it.each([
    // S, midnight equity (beyond 8 dp), R after half-up (D-65), daily floor
    ["10000", "10150.123456785", "10150.12345679", "9950.12345679"],
    ["25000", "24999.999999995", "25000", "24500"],
    ["50000", "50000.000000004", "50000", "49000"],
    ["100000", "101234.567890125", "101234.56789013", "99234.56789013"],
    ["200000", "200000.000000005", "200000.00000001", "196000.00000001"],
  ] as const)(
    "size %s: midnight equity %s rounds to R %s and the floor %s fires at, not one unit before",
    (size, midnightEquity, reference, floor) => {
      expect(dailyReference(size, midnightEquity, EQUITY)).toBe(reference);
      const floors = challengeFloors({
        mode: EQUITY,
        dailyReference: reference,
        highestClosedBalance: size,
        principal: size,
        dailyLossPercent: "2",
        overallLossPercent: "4",
      });
      expect(floors.dailyFloor).toBe(floor);
      expect(evaluate(inside(floor), floors.dailyFloor, floors.trailingFloor)).toBe("NO_BREACH");
      expect(evaluate(floor, floors.dailyFloor, floors.trailingFloor)).toBe("DAILY_LOSS");
      expect(evaluate(past(floor), floors.dailyFloor, floors.trailingFloor)).toBe("DAILY_LOSS");
    },
  );
});

/** size S, high-water H, expected maximum floor H - 0.04 S (literal). */
const MAXIMUM_ROWS = [
  ["10000.00000000", "10000", "9600"],
  ["25000.00000000", "25000", "24000"],
  ["50000.00000000", "50000", "48000"],
  ["100000.00000000", "100000", "96000"],
  ["200000.00000000", "200000", "192000"],
  // H above S: the floor rises with H and stays above S (no lock at the starting balance, D3).
  ["10000.00000000", "10600", "10200"],
  ["25000.00000000", "26500.12345678", "25500.12345678"],
  ["50000.00000000", "52000.00000001", "50000.00000001"],
  ["100000.00000000", "112345.67890123", "108345.67890123"],
  ["200000.00000000", "200000.00000001", "192000.00000001"],
] as const;

describe("ENG-GATE challenge maximum drawdown (EQUITY, D3) per plan and size", () => {
  const rows = PLAN_PHASES.flatMap(({ model, phaseNumber }) =>
    MAXIMUM_ROWS.map(
      ([size, highWater, floor]) =>
        [model.modelId, phaseNumber, size, highWater, floor, model] as const,
    ),
  );
  it.each(rows)(
    "%s phase %i size %s: high-water %s gives maximum floor %s; inside, at and past",
    (_id, _phase, size, highWater, floor, model) => {
      // A daily reference 10% below S keeps the daily floor well under the maximum floor.
      const lowReference = decimalToString(decimalFromString(size).times("0.9"));
      const floors = challengeFloors({
        mode: EQUITY,
        dailyReference: lowReference,
        highestClosedBalance: highWater,
        principal: size,
        dailyLossPercent: model.dailyLossPercent,
        overallLossPercent: model.overallLossPercent,
      });
      expect(decimalFromString(floors.trailingFloor).equals(floor)).toBe(true);
      expect(evaluate(inside(floor), floors.dailyFloor, floors.trailingFloor)).toBe("NO_BREACH");
      expect(evaluate(floor, floors.dailyFloor, floors.trailingFloor)).toBe("MAX_DRAWDOWN");
      expect(evaluate(past(floor), floors.dailyFloor, floors.trailingFloor)).toBe("MAX_DRAWDOWN");
    },
  );

  it.each([
    // stored (possibly stale) H, closed balance, effective H, maximum floor for S = 100000
    ["100000", "100000.00000001", "100000.00000001", "96000.00000001"],
    ["100000", "103000", "103000", "99000"],
    ["103000", "100000", "103000", "99000"],
    ["100000", "100000", "100000", "96000"],
    ["100000", "99999.99999999", "100000", "96000"],
  ] as const)(
    "stored H %s with closed balance %s uses H %s, so the floor %s is never more permissive",
    (storedHighWater, closedBalance, effective, floor) => {
      const highWater = effectiveHighestClosedBalance(storedHighWater, closedBalance);
      expect(decimalFromString(highWater).equals(effective)).toBe(true);
      const floors = challengeFloors({
        mode: EQUITY,
        dailyReference: "90000",
        highestClosedBalance: highWater,
        principal: "100000",
        dailyLossPercent: "2",
        overallLossPercent: "4",
      });
      expect(decimalFromString(floors.trailingFloor).equals(floor)).toBe(true);
      expect(evaluate(inside(floor), floors.dailyFloor, floors.trailingFloor)).toBe("NO_BREACH");
      expect(evaluate(floor, floors.dailyFloor, floors.trailingFloor)).toBe("MAX_DRAWDOWN");
      expect(evaluate(past(floor), floors.dailyFloor, floors.trailingFloor)).toBe("MAX_DRAWDOWN");
    },
  );

  it("both EQUITY floors at the same value fire together as MULTIPLE, and only at the limit", () => {
    // S 100000: R 101000 gives 99000; H 103000 gives 99000.
    const floors = challengeFloors({
      mode: EQUITY,
      dailyReference: "101000",
      highestClosedBalance: "103000",
      principal: "100000",
      dailyLossPercent: "2",
      overallLossPercent: "4",
    });
    expect(floors).toEqual({ dailyFloor: "99000", trailingFloor: "99000" });
    expect(evaluate("99000.00000001", floors.dailyFloor, floors.trailingFloor)).toBe("NO_BREACH");
    expect(evaluate("99000", floors.dailyFloor, floors.trailingFloor)).toBe("MULTIPLE");
    expect(evaluate("98999.99999999", floors.dailyFloor, floors.trailingFloor)).toBe("MULTIPLE");
  });
});
