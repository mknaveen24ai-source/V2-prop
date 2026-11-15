import { describe, expect, it } from "vitest";
import {
  CompetitionDomainError,
  assertCompetitionRuleSnapshot,
  assertCompetitionTransition,
  evaluateCompetitionRisk,
  isRealPrizeEligible,
  rankCompetitionEntries,
  type CompetitionRuleSnapshot,
} from "./index.js";

const ranking = Object.freeze({
  method: "PROFIT_PERCENT" as const,
  version: 1 as const,
  liveBasis: "EQUITY" as const,
  finalBasis: "SETTLED_BALANCE" as const,
  tieBreakers: Object.freeze([
    "LOWER_MAX_DRAWDOWN" as const,
    "EARLIER_SCORE_REACHED" as const,
    "EARLIER_REGISTRATION" as const,
    "ENTRY_PUBLIC_ID" as const,
  ]),
});

const snapshot: CompetitionRuleSnapshot = Object.freeze({
  schema: "PROP_VENTURAS_COMPETITION_RULES",
  version: 1,
  startingBalance: "100000",
  currency: "USD",
  leverageByAssetClass: Object.freeze({ FOREX: "30", METAL: "20", INDEX: "10" }),
  allowedSymbols: Object.freeze(["EURUSD", "XAUUSD"]),
  maxOpenPositions: 5,
  maxLotSize: "10",
  hedgingAllowed: false,
  ranking,
  risk: Object.freeze({
    maxDailyLossPercent: "5",
    maxDrawdownPercent: "10",
    dailyReference: "BROKER_DAY_START_BALANCE",
    maximumDrawdownReference: "STARTING_BALANCE",
    consequence: "DISQUALIFY",
  }),
  endPolicy: Object.freeze({
    positionHandling: "FORCE_CLOSE",
    stalePricePolicy: "HOLD_FINALIZATION",
  }),
});

describe("competition domain", () => {
  it("validates an independent versioned competition snapshot and rejects unsupported ranking", () => {
    expect(assertCompetitionRuleSnapshot(snapshot)).toBe(snapshot);
    expect(() =>
      assertCompetitionRuleSnapshot({
        ...snapshot,
        ranking: { ...ranking, method: "RISK_ADJUSTED" as "PROFIT_PERCENT" },
      }),
    ).toThrowError(CompetitionDomainError);
  });

  it("permits only the explicit lifecycle graph", () => {
    expect(() => assertCompetitionTransition("REGISTRATION_OPEN", "ACTIVE")).not.toThrow();
    expect(() => assertCompetitionTransition("ACTIVE", "COMPLETED")).toThrowError(
      "Competition cannot transition from ACTIVE to COMPLETED",
    );
  });

  it("ranks with exact decimals and deterministic tie-breakers", () => {
    const registeredAt = new Date("2030-01-01T00:00:00.000Z");
    const results = rankCompetitionEntries(
      [
        {
          entryId: "later",
          publicEntryId: "COMP-E-2",
          participantType: "REAL",
          status: "ACTIVE",
          startingBalance: "100000",
          balance: "101000",
          equity: "101500",
          maximumDrawdownPercent: "3",
          scoreReachedAt: new Date("2030-01-02T01:00:00.000Z"),
          registeredAt,
        },
        {
          entryId: "lower-drawdown",
          publicEntryId: "COMP-E-1",
          participantType: "REAL",
          status: "ACTIVE",
          startingBalance: "100000",
          balance: "101000",
          equity: "101500",
          maximumDrawdownPercent: "2.5",
          scoreReachedAt: new Date("2030-01-02T02:00:00.000Z"),
          registeredAt,
        },
      ],
      ranking,
      { final: false, includeNonReal: false },
    );
    expect(results.map((result) => [result.entryId, result.profitPercent, result.rank])).toEqual([
      ["lower-drawdown", "1.5", 1],
      ["later", "1.5", 2],
    ]);
  });

  it("never lets non-real or disqualified entries consume a prize rank", () => {
    const baseline = {
      status: "ACTIVE" as const,
      startingBalance: "100",
      balance: "100",
      maximumDrawdownPercent: "0",
      scoreReachedAt: null,
      registeredAt: new Date("2030-01-01T00:00:00.000Z"),
    };
    const results = rankCompetitionEntries(
      [
        {
          ...baseline,
          entryId: "test",
          publicEntryId: "A",
          participantType: "TEST",
          equity: "120",
        },
        {
          ...baseline,
          entryId: "dq",
          publicEntryId: "B",
          participantType: "REAL",
          status: "DISQUALIFIED",
          equity: "115",
        },
        {
          ...baseline,
          entryId: "winner",
          publicEntryId: "C",
          participantType: "REAL",
          equity: "110",
        },
      ],
      ranking,
      { final: false, includeNonReal: true },
    );
    expect(results.map(({ entryId, prizeRank }) => [entryId, prizeRank])).toEqual([
      ["test", null],
      ["dq", null],
      ["winner", 1],
    ]);
  });

  it("uses inclusive configured risk thresholds", () => {
    expect(
      evaluateCompetitionRisk({
        startingBalance: "100000",
        brokerDayStartBalance: "98000",
        equity: "93100",
        rule: snapshot.risk,
      }),
    ).toEqual({
      breached: true,
      breachCode: "DAILY_LOSS",
      dailyLossPercent: "5",
      maximumDrawdownPercent: "6.9",
    });
  });

  describe("ENG-GATE competition risk boundaries (inclusive percent of reference)", () => {
    const risk = (
      maxDailyLossPercent: string | null,
      maxDrawdownPercent: string | null,
    ): CompetitionRuleSnapshot["risk"] => ({
      ...snapshot.risk,
      maxDailyLossPercent,
      maxDrawdownPercent,
    });
    const breachCode = (
      startingBalance: string,
      brokerDayStartBalance: string,
      equity: string,
      rule: CompetitionRuleSnapshot["risk"],
    ) =>
      evaluateCompetitionRisk({ startingBalance, brokerDayStartBalance, equity, rule }).breachCode;

    it.each([
      // daily 5% of day start 98000 is a 4900 loss: equity 93100 is the limit.
      ["100000", "98000", "93100.00000001", null],
      ["100000", "98000", "93100", "DAILY_LOSS"],
      ["100000", "98000", "93099.99999999", "DAILY_LOSS"],
      // maximum 10% of start 100000: equity 90000 is the limit (daily kept far away).
      ["100000", "92000", "90000.00000001", null],
      ["100000", "92000", "90000", "MAXIMUM_DRAWDOWN"],
      ["100000", "92000", "89999.99999999", "MAXIMUM_DRAWDOWN"],
      // both reached: daily is reported first.
      ["100000", "100000", "90000", "DAILY_LOSS"],
    ] as const)(
      "start %s, day start %s, equity %s -> %s",
      (starting, dayStart, equity, expected) => {
        expect(breachCode(starting, dayStart, equity, snapshot.risk)).toBe(expected);
      },
    );

    it.each([
      // A null threshold disables only that rule.
      [null, "10", "100000", "90000", "MAXIMUM_DRAWDOWN"],
      [null, "10", "95000", "90000.00000001", null],
      [null, "10", "95000", "90000", "MAXIMUM_DRAWDOWN"],
      ["5", null, "98000", "93100", "DAILY_LOSS"],
      ["5", null, "98000", "93100.00000001", null],
      ["5", null, "95000", "1", "DAILY_LOSS"],
      [null, null, "98000", "1", null],
    ] as const)(
      "daily %s / maximum %s, day start %s, equity %s -> %s",
      (daily, maximum, dayStart, equity, expected) => {
        expect(breachCode("100000", dayStart, equity, risk(daily, maximum))).toBe(expected);
      },
    );

    // Exact oracle for the configured policy: loss / reference * 100 >= threshold, cross-multiplied
    // in integer minor units so no division or rounding is involved.
    const UNITS = 100_000_000n;
    const units = (value: string): bigint => {
      const [whole, fraction = ""] = value.split(".");
      return BigInt(whole!) * UNITS + BigInt(fraction.padEnd(8, "0"));
    };
    const reached = (reference: string, equity: string, percent: string) =>
      (units(reference) - units(equity)) * 100n * UNITS >= units(percent) * units(reference);
    const atLimit = (reference: string, percent: string) => {
      // the highest 8 dp equity that reaches the limit: floor(reference * (100 - p) / 100)
      const numerator = units(reference) * (100n * UNITS - units(percent));
      const quotient = numerator / (100n * UNITS);
      const text = quotient.toString().padStart(9, "0");
      return `${text.slice(0, -8)}.${text.slice(-8)}`;
    };
    const plusUnit = (value: string) => {
      const next = (units(value) + 1n).toString().padStart(9, "0");
      return `${next.slice(0, -8)}.${next.slice(-8)}`;
    };
    const minusUnit = (value: string) => {
      const next = (units(value) - 1n).toString().padStart(9, "0");
      return `${next.slice(0, -8)}.${next.slice(-8)}`;
    };

    it.each([
      ["99999.99999999", "5"],
      ["98765.43210987", "5"],
      ["123456.78901234", "3.33333333"],
      ["100000.00000001", "7.5"],
      ["9999999.99999999", "5"],
      ["33333.33333333", "4.99999999"],
    ] as const)(
      "uneven day start %s at %s%%: the code agrees with exact arithmetic one unit around the limit",
      (dayStart, percent) => {
        const rule = risk(percent, null);
        const limit = atLimit(dayStart, percent);
        for (const equity of [plusUnit(limit), limit, minusUnit(limit)]) {
          expect(reached(dayStart, equity, percent)).toBe(equity !== plusUnit(limit));
          expect(breachCode("100000000", dayStart, equity, rule)).toBe(
            reached(dayStart, equity, percent) ? "DAILY_LOSS" : null,
          );
        }
      },
    );

    it.each([
      ["99999.99999999", "10"],
      ["123456.78901234", "6.66666667"],
    ] as const)(
      "uneven start %s at %s%% maximum: the code agrees with exact arithmetic",
      (starting, percent) => {
        const rule = risk(null, percent);
        const limit = atLimit(starting, percent);
        for (const equity of [plusUnit(limit), limit, minusUnit(limit)]) {
          expect(breachCode(starting, starting, equity, rule)).toBe(
            reached(starting, equity, percent) ? "MAXIMUM_DRAWDOWN" : null,
          );
        }
      },
    );

    // ENG-GATE ESCALATION (reported to the coordinator, product not changed). The percentage is
    // computed as a decimal.js division at the default 20 significant digits, then compared with
    // `gte`. The admin schema accepts a percent with any number of decimals. With an 8 dp percent
    // and a reference chosen so that loss * 100 - percent * reference = 1e-16, the rounded quotient
    // lands exactly on the threshold and the rule fires one minor unit (1e-8 USD) before the limit.
    // Constructed: 333333333 * 10006999999997 = 1 (mod 1e10), so the exact loss at the limit is
    // 3335.66666333 + 1e-18 and the exact limit equity is 96734.33333663.
    const UNEVEN_REFERENCE = "100069.99999997";
    const UNEVEN_PERCENT = "3.33333333";
    const ONE_UNIT_INSIDE = "96734.33333664";
    const EXACT_LIMIT = "96734.33333663";

    it("constructed uneven reference: exact arithmetic puts the limit at 96734.33333663", () => {
      expect(atLimit(UNEVEN_REFERENCE, UNEVEN_PERCENT)).toBe(EXACT_LIMIT);
      expect(reached(UNEVEN_REFERENCE, ONE_UNIT_INSIDE, UNEVEN_PERCENT)).toBe(false);
      expect(reached(UNEVEN_REFERENCE, EXACT_LIMIT, UNEVEN_PERCENT)).toBe(true);
      // At and past the exact limit the code agrees with exact arithmetic.
      for (const equity of [EXACT_LIMIT, minusUnit(EXACT_LIMIT)]) {
        expect(breachCode("100000000", UNEVEN_REFERENCE, equity, risk(UNEVEN_PERCENT, null))).toBe(
          "DAILY_LOSS",
        );
        expect(breachCode(UNEVEN_REFERENCE, "100000000", equity, risk(null, UNEVEN_PERCENT))).toBe(
          "MAXIMUM_DRAWDOWN",
        );
      }
    });

    // COMP-EXACT: the comparison is now an exact integer cross-multiplication, so these hold.
    it("daily rule does not fire one minor unit inside the exact limit", () => {
      expect(
        breachCode("100000000", UNEVEN_REFERENCE, ONE_UNIT_INSIDE, risk(UNEVEN_PERCENT, null)),
      ).toBeNull();
    });

    it("maximum rule does not fire one minor unit inside the exact limit", () => {
      expect(
        breachCode(UNEVEN_REFERENCE, "100000000", ONE_UNIT_INSIDE, risk(null, UNEVEN_PERCENT)),
      ).toBeNull();
    });
  });

  describe("COMP-EXACT exact inclusive loss comparison", () => {
    const risk = (
      maxDailyLossPercent: string | null,
      maxDrawdownPercent: string | null,
    ): CompetitionRuleSnapshot["risk"] => ({
      ...snapshot.risk,
      maxDailyLossPercent,
      maxDrawdownPercent,
    });
    const decide = (
      startingBalance: string,
      brokerDayStartBalance: string,
      equity: string,
      rule: CompetitionRuleSnapshot["risk"],
    ) => evaluateCompetitionRisk({ startingBalance, brokerDayStartBalance, equity, rule });

    // Independent oracle. Each value is an exact fraction n / 10^k with its own k; the policy
    // (reference - equity) / reference * 100 >= percent is cross-multiplied over the three
    // denominators, so no common scale, division or rounding is involved.
    const fraction = (value: string): { n: bigint; k: number } => {
      const negative = value.startsWith("-");
      const [whole, part = ""] = (negative ? value.slice(1) : value).split(".");
      const n = BigInt(`${whole}${part}`);
      return { n: negative ? -n : n, k: part.length };
    };
    const pow10 = (k: number) => 10n ** BigInt(k);
    const oracleReached = (reference: string, equity: string, percent: string): boolean => {
      const r = fraction(reference);
      const e = fraction(equity);
      const p = fraction(percent);
      // loss = (r.n * 10^e.k - e.n * 10^r.k) / 10^(r.k + e.k)
      const lossNumerator = r.n * pow10(e.k) - e.n * pow10(r.k);
      // loss * 100 / reference >= percent  <=>  lossNumerator * 100 * 10^p.k >= p.n * r.n * 10^e.k
      return lossNumerator * 100n * pow10(p.k) >= p.n * r.n * pow10(e.k);
    };
    const oracleCode = (
      starting: string,
      dayStart: string,
      equity: string,
      daily: string | null,
      maximum: string | null,
    ) =>
      daily !== null && oracleReached(dayStart, equity, daily)
        ? "DAILY_LOSS"
        : maximum !== null && oracleReached(starting, equity, maximum)
          ? "MAXIMUM_DRAWDOWN"
          : null;
    const format = (units: bigint, scale: number): string => {
      const negative = units < 0n;
      const digits = (negative ? -units : units).toString().padStart(scale + 1, "0");
      const text = scale === 0 ? digits : `${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
      return negative ? `-${text}` : text;
    };
    // Highest equity with `scale` decimals that reaches the limit: floor(R * (100 - p) / 100).
    const limitEquity = (reference: string, percent: string, scale: number): string => {
      const r = fraction(reference);
      const p = fraction(percent);
      const numerator = r.n * (100n * pow10(p.k) - p.n) * pow10(scale);
      const denominator = 100n * pow10(p.k) * pow10(r.k);
      return format(numerator / denominator, scale);
    };
    const shift = (value: string, units: bigint, scale: number): string => {
      const f = fraction(value);
      return format(f.n * pow10(scale - f.k) + units, scale);
    };

    it("pins the oracle on hand-checked cases", () => {
      expect(oracleReached("100000", "95000", "5")).toBe(true);
      expect(oracleReached("100000", "95000.00000001", "5")).toBe(false);
      expect(oracleReached("100069.99999997", "96734.33333664", "3.33333333")).toBe(false);
      expect(oracleReached("100069.99999997", "96734.33333663", "3.33333333")).toBe(true);
      expect(limitEquity("100069.99999997", "3.33333333", 8)).toBe("96734.33333663");
    });

    // Mirror case (rule fired late under rounding). With a percent of at most 20 significant
    // digits and an exact subtraction, rounding the quotient to 20 significant digits is monotone
    // and the percent is representable, so the old code could not fire late. A percent with more
    // than 20 significant digits (the Admin schema accepts up to 80 characters) breaks that:
    // 1000 / 30000 * 100 = 3.333... (repeating) is above 3.3333333333333333333333 (22 decimals),
    // but the old quotient 3.3333333333333333333 (20 significant digits) was below it.
    const LONG_PERCENT = "3.3333333333333333333333";
    it("daily rule fires when the exact loss passes a percent longer than 20 digits", () => {
      expect(oracleReached("30000", "29000", LONG_PERCENT)).toBe(true);
      expect(decide("100000000", "30000", "29000", risk(LONG_PERCENT, null)).breachCode).toBe(
        "DAILY_LOSS",
      );
    });

    it("maximum rule fires when the exact loss passes a percent longer than 20 digits", () => {
      expect(decide("30000", "100000000", "29000", risk(null, LONG_PERCENT)).breachCode).toBe(
        "MAXIMUM_DRAWDOWN",
      );
    });

    it.each([
      // reference, percent, equity exactly at the limit
      ["100000", "5", "95000"],
      ["123456.78", "2.5", "120370.3605"],
      ["98765.43210987", "10", "88888.888898883"],
      ["0.00000004", "25", "0.00000003"],
    ] as const)(
      "exactly at the limit fires: reference %s, percent %s, equity %s",
      (ref, pct, eq) => {
        // the oracle proves loss * 100 == percent * reference exactly
        const r = fraction(ref);
        const e = fraction(eq);
        const p = fraction(pct);
        const scale = Math.max(r.k, e.k, p.k);
        const [rs, es, ps] = [r, e, p].map((f) => f.n * pow10(scale - f.k));
        expect((rs! - es!) * 100n * pow10(scale)).toBe(ps! * rs!);
        expect(decide("100000000", ref, eq, risk(pct, null)).breachCode).toBe("DAILY_LOSS");
        expect(decide(ref, "100000000", eq, risk(null, pct)).breachCode).toBe("MAXIMUM_DRAWDOWN");
        expect(decide("100000000", ref, shift(eq, 1n, 9), risk(pct, null)).breachCode).toBeNull();
        expect(decide(ref, "100000000", shift(eq, 1n, 9), risk(null, pct)).breachCode).toBeNull();
      },
    );

    it.each([
      // largest canonical reference the 80-character schema allows, and very small references
      [`${"9".repeat(71)}.12345678`, "3.33333333"],
      [`${"9".repeat(79)}`, "7.5"],
      [`1${"0".repeat(40)}.00000001`, "4.99999999"],
      ["0.00000001", "100"],
      ["0.00000003", "33.33333333"],
      ["0.00000007", "0.00000001"],
      ["0.1", "12.34567891"],
    ] as const)(
      "very large or small reference %s at percent %s agrees with the oracle",
      (ref, pct) => {
        const limit = limitEquity(ref, pct, 8);
        for (const equity of [shift(limit, 1n, 8), limit, shift(limit, -1n, 8)]) {
          expect(decide("1", ref, equity, risk(pct, null)).breachCode).toBe(
            oracleReached(ref, equity, pct) ? "DAILY_LOSS" : null,
          );
          expect(decide(ref, "1", equity, risk(null, pct)).breachCode).toBe(
            oracleReached(ref, equity, pct) ? "MAXIMUM_DRAWDOWN" : null,
          );
        }
        expect(oracleReached(ref, limit, pct)).toBe(true);
        expect(oracleReached(ref, shift(limit, 1n, 8), pct)).toBe(false);
      },
    );

    it("null thresholds keep their behavior and reported figures", () => {
      expect(decide("100000", "98000", "1", risk(null, null))).toEqual({
        breached: false,
        breachCode: null,
        dailyLossPercent: "99.998979591836734694",
        maximumDrawdownPercent: "99.999",
      });
      expect(decide("100000", "98000", "93100", risk(null, "10"))).toEqual({
        breached: false,
        breachCode: null,
        dailyLossPercent: "5",
        maximumDrawdownPercent: "6.9",
      });
      expect(decide("100000", "98000", "93100", risk("5", null)).breachCode).toBe("DAILY_LOSS");
      expect(decide("100000", "100000", "90000", risk(null, "10")).breachCode).toBe(
        "MAXIMUM_DRAWDOWN",
      );
    });

    // The pre-COMP-EXACT verdict was max(0, loss%) >= threshold, so a zero or negative threshold
    // fired on every evaluation, even in profit. evaluateCompetitionRisk does not range-check the
    // percent itself (assertCompetitionRuleSnapshot does), so that verdict must be kept here.
    it("a zero or negative daily threshold fires even while the account is in profit", () => {
      expect(decide("100000", "100000", "110000", risk("0", null))).toEqual({
        breached: true,
        breachCode: "DAILY_LOSS",
        dailyLossPercent: "0",
        maximumDrawdownPercent: "0",
      });
      expect(decide("100000", "100000", "110000", risk("-5", null)).breachCode).toBe("DAILY_LOSS");
      expect(decide("100000", "100000", "100000", risk("0", "10")).breachCode).toBe("DAILY_LOSS");
    });

    it("a zero or negative maximum threshold fires when the daily rule does not", () => {
      expect(decide("100000", "100000", "110000", risk(null, "0"))).toEqual({
        breached: true,
        breachCode: "MAXIMUM_DRAWDOWN",
        dailyLossPercent: "0",
        maximumDrawdownPercent: "0",
      });
      expect(decide("100000", "100000", "110000", risk("5", "0")).breachCode).toBe(
        "MAXIMUM_DRAWDOWN",
      );
      expect(decide("100000", "100000", "110000", risk(null, "-5")).breachCode).toBe(
        "MAXIMUM_DRAWDOWN",
      );
    });

    it("agrees with the exact oracle on 4000 generated inputs, a quarter beyond 20 digits", () => {
      // mulberry32: deterministic, so a failure is reproducible from the printed case.
      let seed = 0x5eed_c0de;
      const next = () => {
        seed = (seed + 0x6d2b79f5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
      const int = (max: number) => Math.floor(next() * max);
      // a canonical decimal in [0, wholeMax) with 0 to 8 random decimals (trailing zeros allowed)
      const decimals = (wholeMax: number): string => {
        const scale = int(9);
        let units = BigInt(int(wholeMax));
        for (let i = 0; i < scale; i += 1) units = units * 10n + BigInt(int(10));
        return format(units, scale);
      };
      const positive = (value: string) => (fraction(value).n === 0n ? "0.00000001" : value);
      const percent = (): string => positive(decimals(100));
      const reference = (): string =>
        positive(decimals([10, 1_000, 100_000, 10_000_000, 2_000_000_000][int(5)]!));
      const nearLimit = (ref: string, pct: string): string =>
        shift(limitEquity(ref, pct, 8), BigInt(int(5) - 2), 8);
      const wholeOf = (value: string) => Number(value.split(".")[0]);
      const digitString = (length: number): string =>
        Array.from({ length }, () => String(int(10))).join("");
      // a canonical decimal with a 30 to 40 digit whole part and 0 to 8 decimals
      const bigReference = (): string => {
        const scale = int(9);
        const whole = `${1 + int(9)}${digitString(29 + int(11))}`;
        return scale === 0 ? whole : `${whole}.${digitString(scale)}`;
      };
      // an equity strictly between 0 and the reference, with 8 decimals
      const below = (ref: string): string => {
        const r = fraction(ref);
        return format((r.n * pow10(8 - r.k) * BigInt(1 + int(999_999))) / 1_000_000n, 8);
      };
      // the exact loss percent of `equity` against `ref`, cut down or up to `scale` decimals; with
      // 21 to 30 decimals it lies closer to the loss than a 20-significant-digit quotient can
      const edgePercent = (ref: string, equity: string, scale: number, up: boolean): string => {
        const r = fraction(ref);
        const e = fraction(equity);
        const numerator = (r.n * pow10(e.k) - e.n * pow10(r.k)) * 100n * pow10(scale);
        const denominator = r.n * pow10(e.k);
        const quotient = numerator / denominator;
        const cut = up && quotient * denominator !== numerator ? quotient + 1n : quotient;
        return positive(format(cut, scale));
      };
      let checked = 0;
      let reachedCount = 0;
      let wideCount = 0;
      for (let i = 0; i < 4000; i += 1) {
        // One case in four leaves the 8-decimal range, where rounding a quotient to 20
        // significant digits gives a wrong verdict: either both references get 30 to 40 digits,
        // or one rule gets a percent with 21 to 30 decimals cut at the exact loss.
        const wide = int(4) === 0 ? (int(2) === 0 ? "reference" : "percent") : null;
        const starting = wide === "reference" ? bigReference() : reference();
        const dayStart = wide === "reference" ? bigReference() : reference();
        let daily = int(10) === 0 ? null : percent();
        let maximum = int(10) === 0 ? null : percent();
        const mode = int(3);
        let equity: string;
        if (wide === "percent") {
          const onDaily = mode !== 1;
          const ref = onDaily ? dayStart : starting;
          equity = below(ref);
          const edge = edgePercent(ref, equity, 21 + int(10), int(2) === 0);
          if (onDaily) daily = edge;
          else maximum = edge;
        } else {
          equity =
            mode === 0 && daily !== null
              ? nearLimit(dayStart, daily)
              : mode === 1 && maximum !== null
                ? nearLimit(starting, maximum)
                : wide === "reference"
                  ? bigReference()
                  : decimals(wholeOf(dayStart) + 2);
        }
        const expected = oracleCode(starting, dayStart, equity, daily, maximum);
        const actual = decide(starting, dayStart, equity, risk(daily, maximum));
        if (actual.breachCode !== expected) {
          throw new Error(
            `mismatch: start ${starting}, day start ${dayStart}, equity ${equity}, daily ${daily}, maximum ${maximum}: got ${actual.breachCode}, want ${expected}`,
          );
        }
        expect(actual.breached).toBe(expected !== null);
        checked += 1;
        if (expected !== null) reachedCount += 1;
        if (wide !== null) wideCount += 1;
      }
      expect(checked).toBe(4000);
      // the generator must exercise both verdicts, not only one side of the limit
      expect(reachedCount).toBeGreaterThan(400);
      expect(reachedCount).toBeLessThan(3600);
      // about one case in four must be outside the 8-decimal, 20-digit range
      expect(wideCount).toBeGreaterThan(800);
      expect(wideCount).toBeLessThan(1200);
    });
  });

  it("requires completed validated real results and approved KYC for cash", () => {
    const input = {
      competitionStatus: "COMPLETED" as const,
      participantType: "REAL" as const,
      entryStatus: "ENDED" as const,
      finalRankValidated: true,
      kycStatus: "APPROVED",
      rewardType: "CASH" as const,
    };
    expect(isRealPrizeEligible(input)).toBe(true);
    expect(isRealPrizeEligible({ ...input, participantType: "TEST" })).toBe(false);
    expect(isRealPrizeEligible({ ...input, kycStatus: "SUBMITTED" })).toBe(false);
    expect(isRealPrizeEligible({ ...input, rewardType: "CERTIFICATE", kycStatus: null })).toBe(
      true,
    );
  });
});
