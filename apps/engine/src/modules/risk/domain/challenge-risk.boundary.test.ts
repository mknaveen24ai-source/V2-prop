import { describe, expect, it } from "vitest";
import {
  dailyReference,
  evaluateChallengeRisk,
  evaluationFloor,
  riskFloor,
  roundHalfUpToRiskScale,
  trailingHighWater,
} from "./challenge-risk.js";

/**
 * Table-driven boundary rows for the evaluation drawdown rules (Phase 07).
 * Money is numeric(24,8): 1e-8 is the minor unit. D-65: reference and floor are half-up 8 dp values
 * and live equity is compared (inclusively) against the stored 8 dp floor.
 */
const ELIGIBLE = "ELIGIBLE" as const;

function daily(reference: string, percent: string, equity: string, trailingFloor = "0") {
  return evaluateChallengeRisk({
    accountStatus: "ACTIVE",
    liveEquity: equity,
    dailyFloor: riskFloor(reference, percent),
    trailingFloor,
    eligibility: ELIGIBLE,
  }).type;
}
function trailing(highWater: string, percent: string, equity: string, dailyFloor = "0") {
  return evaluateChallengeRisk({
    accountStatus: "ACTIVE",
    liveEquity: equity,
    dailyFloor,
    trailingFloor: riskFloor(highWater, percent),
    eligibility: ELIGIBLE,
  }).type;
}

describe("riskFloor is a half-up 8 dp value (D-65)", () => {
  it.each([
    ["100000", "2", "98000"],
    ["100000", "4", "96000"],
    ["110000", "4", "105600"],
    ["125000", "4", "120000"],
    ["100123.45", "2", "98120.981"],
    // x * 98 / 100 has up to 10 decimals: digits 9-10 decide the half-up rounding of the 8th.
    ["100000.00000001", "2", "98000.00000001"], // raw 98000.0000000098
    ["100000.00000022", "2", "98000.00000022"], // raw 98000.0000002156 -> up
    ["100000.00000028", "2", "98000.00000027"], // raw 98000.0000002744 -> down
    ["100000.00000025", "2", "98000.00000025"], // raw 98000.000000245  -> exactly half, up
    ["100012.34567891", "4", "96011.85185175"], // raw 96011.8518517536
    ["10150.12345679", "2", "9947.12098765"], // raw 9947.1209876542
    ["0.00000025", "2", "0.00000025"], // raw 0.000000245 -> half up
    ["0.00000024", "2", "0.00000024"], // raw 0.0000002352 -> 0.00000024
  ] as const)("riskFloor(%s, %s%%) = %s", (reference, percent, expected) => {
    expect(riskFloor(reference, percent)).toBe(expected);
  });

  it("is exact for a 16 digit reference (a 20 significant digit product would round early)", () => {
    // 1234567890123456.78901235 * 98 needs 26 significant digits; exact value 1209876532320987.653232103.
    expect(riskFloor("1234567890123456.78901235", "2")).toBe("1209876532320987.6532321");
  });

  it.each([
    ["0", false],
    ["0.00000001", true],
    ["100", true],
    ["100.00000001", false],
    ["-1", false],
  ] as const)("percent %s accepted: %s", (percent, accepted) => {
    if (accepted) expect(() => riskFloor("100000", percent)).not.toThrow();
    else expect(() => riskFloor("100000", percent)).toThrow(RangeError);
  });
  it("a 100 percent rule leaves a zero floor", () => {
    expect(riskFloor("100000", "100")).toBe("0");
  });
});

describe("roundHalfUpToRiskScale", () => {
  it.each([
    ["10000", "10000"],
    ["10000.000000004", "10000"],
    ["10000.000000005", "10000.00000001"],
    ["10000.000000006", "10000.00000001"],
    ["10000.123456785", "10000.12345679"],
    ["10000.123456784", "10000.12345678"],
    ["0.000000005", "0.00000001"],
  ] as const)("%s -> %s", (value, expected) => {
    expect(roundHalfUpToRiskScale(value)).toBe(expected);
  });
});

describe("daily drawdown boundary at the stored 8 dp floor", () => {
  it.each([
    // reference, percent, equity => expected, one minor unit around the limit
    ["100000", "2", "98000.00000001", "NO_BREACH"],
    ["100000", "2", "98000", "DAILY_LOSS"],
    ["100000", "2", "97999.99999999", "DAILY_LOSS"],
    ["100123.45", "2", "98120.98100001", "NO_BREACH"],
    ["100123.45", "2", "98120.981", "DAILY_LOSS"],
    ["100123.45", "2", "98120.98099999", "DAILY_LOSS"],
    // sub-minor floor 98000.0000000098 is stored as 98000.00000001: that value is the limit
    ["100000.00000001", "2", "98000.00000002", "NO_BREACH"],
    ["100000.00000001", "2", "98000.00000001", "DAILY_LOSS"],
    ["100000.00000001", "2", "98000", "DAILY_LOSS"],
    // exactly-half rounding case: stored floor 98000.00000025
    ["100000.00000025", "2", "98000.00000026", "NO_BREACH"],
    ["100000.00000025", "2", "98000.00000025", "DAILY_LOSS"],
    ["100000.00000025", "2", "98000.00000024", "DAILY_LOSS"],
    // size matrix, 2%
    ["10000", "2", "9800.00000001", "NO_BREACH"],
    ["10000", "2", "9800", "DAILY_LOSS"],
    ["25000", "2", "24500.00000001", "NO_BREACH"],
    ["25000", "2", "24500", "DAILY_LOSS"],
    ["50000", "2", "49000.00000001", "NO_BREACH"],
    ["50000", "2", "49000", "DAILY_LOSS"],
    ["200000", "2", "196000.00000001", "NO_BREACH"],
    ["200000", "2", "196000", "DAILY_LOSS"],
    ["200000", "2", "195999.99999999", "DAILY_LOSS"],
  ] as const)("reference %s @%s%% equity %s => %s", (reference, percent, equity, expected) => {
    expect(daily(reference, percent, equity)).toBe(expected);
  });

  it.each([
    // spec D1/D-65 end to end: reference = half-up 8 dp of the 00:00 UTC equity (balance ignored)
    ["10000", "10150.123456785", "9950.12345679", "DAILY_LOSS"],
    ["10000", "10150.123456785", "9950.1234568", "NO_BREACH"],
    ["10000", "10150.123456785", "9950.12345678", "DAILY_LOSS"],
    ["10000", "9990", "9790", "DAILY_LOSS"], // equity below balance: equity is the reference
    ["10000", "9990", "9790.00000001", "NO_BREACH"],
    ["10000", "10000", "9800", "DAILY_LOSS"],
    ["10000.00000001", "10000", "9800", "DAILY_LOSS"], // balance above equity: equity wins
    ["10000.00000001", "10000", "9800.00000001", "NO_BREACH"],
    ["10000", "10000.00000001", "9800.00000001", "DAILY_LOSS"],
    ["10000", "10000.00000001", "9800.00000002", "NO_BREACH"],
  ] as const)(
    "balance %s equity %s: live equity %s => %s",
    (balance, midnightEquity, liveEquity, expected) => {
      const reference = dailyReference(balance, midnightEquity, "EOD_EQUITY");
      expect(
        evaluateChallengeRisk({
          accountStatus: "ACTIVE",
          liveEquity,
          dailyFloor: evaluationFloor(reference, "10000", "2"),
          trailingFloor: "0",
          eligibility: "ELIGIBLE",
        }).type,
      ).toBe(expected);
    },
  );
});

describe("trailing drawdown boundary (D-03: closed-balance high-water, no lock)", () => {
  it.each([
    ["100000", "4", "96000.00000001", "NO_BREACH"],
    ["100000", "4", "96000", "MAX_DRAWDOWN"],
    ["100000", "4", "95999.99999999", "MAX_DRAWDOWN"],
    ["110000", "4", "105600.00000001", "NO_BREACH"],
    ["110000", "4", "105600", "MAX_DRAWDOWN"],
    ["110000", "4", "105599.99999999", "MAX_DRAWDOWN"],
    // high-water above the 100000 start: the floor stays above start (no lock at starting balance)
    ["125000", "4", "120000.00000001", "NO_BREACH"],
    ["125000", "4", "120000", "MAX_DRAWDOWN"],
    ["125000", "4", "119999.99999999", "MAX_DRAWDOWN"],
    // eight decimal high-water: stored floor 96011.85185175 (raw 96011.8518517536)
    ["100012.34567891", "4", "96011.85185176", "NO_BREACH"],
    ["100012.34567891", "4", "96011.85185175", "MAX_DRAWDOWN"],
    ["100012.34567891", "4", "96011.85185174", "MAX_DRAWDOWN"],
    ["10000", "4", "9600.00000001", "NO_BREACH"],
    ["10000", "4", "9600", "MAX_DRAWDOWN"],
    ["25000", "4", "24000", "MAX_DRAWDOWN"],
    ["50000", "4", "48000", "MAX_DRAWDOWN"],
    ["200000", "4", "192000.00000001", "NO_BREACH"],
    ["200000", "4", "192000", "MAX_DRAWDOWN"],
  ] as const)("high-water %s @%s%% equity %s => %s", (highWater, percent, equity, expected) => {
    expect(trailing(highWater, percent, equity)).toBe(expected);
  });
});

describe("both floors", () => {
  it.each([
    // daily floor 98000 (reference 100000 @2), trailing floor 105600 (high-water 110000 @4)
    ["105600.00000001", "NO_BREACH"],
    ["105600", "MAX_DRAWDOWN"],
    ["98000.00000001", "MAX_DRAWDOWN"],
    ["98000", "MULTIPLE"],
    ["97999.99999999", "MULTIPLE"],
  ] as const)(
    "daily floor 98000 below trailing floor 105600: equity %s => %s",
    (equity, expected) => {
      expect(
        evaluateChallengeRisk({
          accountStatus: "ACTIVE",
          liveEquity: equity,
          dailyFloor: riskFloor("100000", "2"),
          trailingFloor: riskFloor("110000", "4"),
          eligibility: ELIGIBLE,
        }).type,
      ).toBe(expected);
    },
  );
  it.each([
    // daily floor above trailing floor: reference 125000 @2 = 122500, high-water 100000 @4 = 96000
    ["122500.00000001", "NO_BREACH"],
    ["122500", "DAILY_LOSS"],
    ["96000.00000001", "DAILY_LOSS"],
    ["96000", "MULTIPLE"],
  ] as const)(
    "daily floor 122500 above trailing floor 96000: equity %s => %s",
    (equity, expected) => {
      expect(
        evaluateChallengeRisk({
          accountStatus: "ACTIVE",
          liveEquity: equity,
          dailyFloor: riskFloor("125000", "2"),
          trailingFloor: riskFloor("100000", "4"),
          eligibility: ELIGIBLE,
        }).type,
      ).toBe(expected);
    },
  );
  it("only an ACTIVE account breaches and a non-ELIGIBLE price suspends evaluation first", () => {
    const base = {
      liveEquity: "1",
      dailyFloor: "98000",
      trailingFloor: "96000",
    } as const;
    expect(
      evaluateChallengeRisk({ ...base, accountStatus: "BREACH_PROCESSING", eligibility: ELIGIBLE })
        .type,
    ).toBe("NO_BREACH");
    expect(
      evaluateChallengeRisk({ ...base, accountStatus: "ACTIVE", eligibility: "STALE_PRICE" }).type,
    ).toBe("EVALUATION_SUSPENDED");
    expect(
      evaluateChallengeRisk({
        ...base,
        liveEquity: "98000",
        accountStatus: "ACTIVE",
        eligibility: "UNRECONCILED_PRICE",
      }).type,
    ).toBe("EVALUATION_SUSPENDED");
  });
});

describe("dailyReference: EOD equity half-up 8 dp (spec D1, D-65)", () => {
  it.each([
    // balance, equity, expected
    ["10000", "10000", "10000"],
    ["10000", "10000.00000001", "10000.00000001"],
    ["10000", "9999.99999999", "9999.99999999"],
    ["10000.00000001", "10000", "10000"],
    ["10000", "10150", "10150"],
    // equity beyond 8 dp: half-up at the ninth decimal
    ["10000", "10000.000000004", "10000"],
    ["10000", "10000.000000005", "10000.00000001"],
    ["10000", "10000.000000006", "10000.00000001"],
    ["10000", "10150.123456785", "10150.12345679"],
    ["10000", "10150.123456784", "10150.12345678"],
    // equity is the reference even when it is below the closed balance
    ["10000.00000001", "10000.000000005", "10000.00000001"],
    ["10000.00000001", "10000.000000011", "10000.00000001"],
    ["10000.00000001", "10000.000000015", "10000.00000002"],
    ["10000", "9000", "9000"],
  ] as const)("balance %s equity %s => %s", (balance, equity, expected) => {
    expect(dailyReference(balance, equity, "EOD_EQUITY")).toBe(expected);
  });
  it.each([
    ["10000", "10150", "10000"],
    ["10000", "9000", "10000"],
    ["10000.12345678", "10000.99999999", "10000.12345678"],
  ] as const)(
    "legacy closed-balance basis keeps balance %s despite equity %s",
    (b, e, expected) => {
      expect(dailyReference(b, e, "EOD_CLOSED_BALANCE")).toBe(expected);
    },
  );
  it("rejects an unknown mode", () => {
    expect(() => dailyReference("1", "1", "EOD_MAX" as never)).toThrow(RangeError);
  });
});

describe("trailingHighWater raises only on a strictly higher closed balance (D-03)", () => {
  it.each([
    // stored, closed, raised, resulting high-water
    ["100000", "100000", false, "100000"],
    ["100000", "100000.00000001", true, "100000.00000001"],
    ["100000", "99999.99999999", false, "100000"],
    ["110000", "100000", false, "110000"], // never moves down
    ["100000", "125000", true, "125000"], // no lock at the starting balance
    ["100012.34567891", "100012.34567891", false, "100012.34567891"],
    ["100012.34567891", "100012.34567892", true, "100012.34567892"],
  ] as const)("stored %s closed %s => raised %s (%s)", (stored, closed, raised, highWater) => {
    expect(trailingHighWater(stored, closed)).toEqual({ highWater, raised });
  });
  it("derives the floor from the resulting closed-balance high-water, not from equity", () => {
    const result = trailingHighWater("100000", "100012.34567891");
    expect(riskFloor(result.highWater, "4")).toBe("96011.85185175");
  });
});
