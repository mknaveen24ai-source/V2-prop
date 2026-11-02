import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SUBSCRIPTION_WEEK_HOURS,
  SUBSCRIPTION_WEEK_MS,
  TERMINAL_WINDOW_HOURS,
  TERMINAL_WINDOW_MS,
  addSubscriptionWeeks,
  coverageState,
  extendCoverage,
  inactivityDeadline,
  isInactivityDue,
  isUnpaidTerminal,
  subscriptionDurationHours,
  subscriptionDurationMs,
  unpaidTerminalInstant,
} from "./rolling-subscription.js";
import * as barrel from "./index.js";

const HOUR = 3_600_000;
const at = (iso: string) => new Date(iso);

const STARTS = [
  "2026-01-01T00:00:00.000Z",
  "2026-02-14T13:45:10.123Z",
  "2026-03-07T23:59:59.999Z",
  "2026-03-08T06:59:59.999Z",
  "2026-03-08T07:00:00.000Z",
  "2026-03-09T00:00:00.000Z",
  "2026-06-30T23:59:59.999Z",
  "2026-10-31T23:59:59.999Z",
  "2026-11-01T05:59:59.999Z",
  "2026-11-01T06:00:00.000Z",
  "2026-11-04T14:37:00.000Z",
  "2026-12-31T23:59:59.999Z",
];

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("rolling subscription constants", () => {
  it("fixes the week at 168 hours and the terminal windows at 240 hours", () => {
    expect(SUBSCRIPTION_WEEK_HOURS * HOUR).toBe(SUBSCRIPTION_WEEK_MS);
    expect(TERMINAL_WINDOW_HOURS * HOUR).toBe(TERMINAL_WINDOW_MS);
    expect(SUBSCRIPTION_WEEK_MS).toBe(604_800_000);
    expect(TERMINAL_WINDOW_MS).toBe(864_000_000);
  });

  it("exports every name through the time barrel", () => {
    expect(barrel.extendCoverage).toBe(extendCoverage);
    expect(barrel.TERMINAL_WINDOW_MS).toBe(TERMINAL_WINDOW_MS);
    expect(barrel.isInactivityDue).toBe(isInactivityDue);
    expect(typeof barrel.SystemClock).toBe("function");
  });
});

describe("V01 exact 168-hour weeks on any UTC instant", () => {
  it.each([1, 2, 3, 4].flatMap((weeks) => STARTS.map((start) => [weeks, start] as const)))(
    "adds %i week(s) to %s",
    (weeks, start) => {
      const from = at(start);
      expect(subscriptionDurationHours(weeks)).toBe(weeks * 168);
      expect(subscriptionDurationMs(weeks)).toBe(weeks * 168 * HOUR);
      expect(addSubscriptionWeeks(from, weeks).getTime() - from.getTime()).toBe(weeks * 168 * HOUR);
    },
  );

  it.each(["America/New_York", "Asia/Kolkata", "UTC"])(
    "is identical under host time zone %s",
    async (zone) => {
      const original = process.env["TZ"];
      try {
        vi.stubEnv("TZ", zone);
        vi.resetModules();
        const module = await import("./rolling-subscription.js");
        const results = STARTS.map((start) =>
          module.addSubscriptionWeeks(at(start), 2).toISOString(),
        );
        expect(results).toEqual(
          STARTS.map((start) => new Date(at(start).getTime() + 2 * 168 * HOUR).toISOString()),
        );
        const crossing = module.extendCoverage({
          currentPaidThrough: null,
          at: at("2026-03-08T06:00:00.000Z"),
          weeks: 1,
        });
        expect(crossing.end.toISOString()).toBe("2026-03-15T06:00:00.000Z");
      } finally {
        if (original === undefined) delete process.env["TZ"];
        else process.env["TZ"] = original;
      }
    },
  );

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    "rejects invalid weeks %s",
    (weeks) => {
      expect(() => subscriptionDurationMs(weeks)).toThrow("ROLLING_WEEKS_INVALID");
      expect(() => subscriptionDurationHours(weeks)).toThrow("ROLLING_WEEKS_INVALID");
      expect(() => addSubscriptionWeeks(at("2026-01-01T00:00:00Z"), weeks)).toThrow(
        "ROLLING_WEEKS_INVALID",
      );
    },
  );

  it("rejects weeks whose result is not representable", () => {
    expect(() => subscriptionDurationMs(Number.MAX_SAFE_INTEGER)).toThrow("ROLLING_RANGE_INVALID");
    expect(() => addSubscriptionWeeks(at("2026-01-01T00:00:00Z"), 20_000_000)).toThrow(
      "ROLLING_RANGE_INVALID",
    );
  });

  it("rejects invalid instants", () => {
    expect(() => addSubscriptionWeeks(new Date("nope"), 1)).toThrow("ROLLING_TIME_INVALID");
    expect(() => inactivityDeadline(new Date(Number.NaN))).toThrow("ROLLING_TIME_INVALID");
    expect(() => isInactivityDue(at("2026-01-01T00:00:00Z"), new Date("x"))).toThrow(
      "ROLLING_TIME_INVALID",
    );
    expect(() => extendCoverage({ currentPaidThrough: null, at: new Date("x"), weeks: 1 })).toThrow(
      "ROLLING_TIME_INVALID",
    );
  });
});

describe("V03 and V04 coverage extension", () => {
  const now = at("2026-11-04T14:37:00.000Z");

  it("starts the first coverage at the payment instant", () => {
    const initial = extendCoverage({ currentPaidThrough: null, at: now, weeks: 1 });
    expect(initial.kind).toBe("INITIAL");
    expect(initial.start.getTime()).toBe(now.getTime());
    expect(initial.end.getTime()).toBe(now.getTime() + 168 * HOUR);
    expect(initial.addedMs).toBe(168 * HOUR);
  });

  it("retains an unexpired remainder of exactly 48 hours", () => {
    const paidThrough = new Date(now.getTime() + 48 * HOUR);
    const advance = extendCoverage({ currentPaidThrough: paidThrough, at: now, weeks: 1 });
    expect(advance.kind).toBe("ADVANCE");
    expect(advance.start.getTime()).toBe(paidThrough.getTime());
    expect(advance.end.getTime() - now.getTime()).toBe(216 * HOUR);
  });

  it("retains a one-millisecond remainder", () => {
    const paidThrough = new Date(now.getTime() + 1);
    const advance = extendCoverage({ currentPaidThrough: paidThrough, at: now, weeks: 2 });
    expect(advance.kind).toBe("ADVANCE");
    expect(advance.end.getTime()).toBe(paidThrough.getTime() + 2 * 168 * HOUR);
  });

  it("is associative: two advances equal one advance of the summed weeks", () => {
    const paidThrough = new Date(now.getTime() + 30 * HOUR);
    const first = extendCoverage({ currentPaidThrough: paidThrough, at: now, weeks: 1 });
    const second = extendCoverage({ currentPaidThrough: first.end, at: now, weeks: 1 });
    const both = extendCoverage({ currentPaidThrough: paidThrough, at: now, weeks: 2 });
    expect(second.end.getTime()).toBe(both.end.getTime());
  });

  it("treats paidThrough equal to the payment instant as LATE (half-open)", () => {
    const late = extendCoverage({ currentPaidThrough: now, at: now, weeks: 1 });
    expect(late.kind).toBe("LATE");
    expect(late.start.getTime()).toBe(now.getTime());
  });

  it("starts a late payment at the payment instant and adds no arrears", () => {
    const paidThrough = new Date(now.getTime() - 3 * 24 * HOUR);
    const late = extendCoverage({ currentPaidThrough: paidThrough, at: now, weeks: 1 });
    expect(late.kind).toBe("LATE");
    expect(late.start.getTime()).toBe(now.getTime());
    expect(late.end.getTime()).toBe(now.getTime() + 168 * HOUR);
    expect(late.addedMs).toBe(168 * HOUR);
  });

  it("still computes a late extension after the terminal instant (refusal belongs to the authority)", () => {
    const paidThrough = new Date(now.getTime() - 11 * 24 * HOUR);
    expect(isUnpaidTerminal(paidThrough, now)).toBe(true);
    expect(extendCoverage({ currentPaidThrough: paidThrough, at: now, weeks: 1 }).kind).toBe(
      "LATE",
    );
  });
});

describe("coverage state, inactivity and unpaid terminal windows", () => {
  const activated = at("2026-11-01T00:00:00.000Z");
  const paidThrough = at("2026-11-08T00:00:00.000Z");

  it.each([
    ["2026-10-31T23:59:59.999Z", "PENDING"],
    ["2026-11-01T00:00:00.000Z", "ACTIVE"],
    ["2026-11-07T23:59:59.999Z", "ACTIVE"],
    ["2026-11-08T00:00:00.000Z", "EXPIRED"],
    ["2026-11-20T00:00:00.000Z", "EXPIRED"],
  ])("coverageState at %s is %s", (when, expected) => {
    expect(coverageState({ activatedAt: activated, paidThrough, at: at(when) })).toBe(expected);
  });

  it("is PENDING when never paid", () => {
    expect(coverageState({ activatedAt: activated, paidThrough: null, at: activated })).toBe(
      "PENDING",
    );
    expect(coverageState({ activatedAt: null, paidThrough: null, at: activated })).toBe("PENDING");
  });

  it("is PENDING before activation even when paid", () => {
    expect(coverageState({ activatedAt: null, paidThrough, at: activated })).toBe("PENDING");
  });

  it("makes equality terminal for the unpaid window", () => {
    const terminal = unpaidTerminalInstant(paidThrough);
    expect(terminal.toISOString()).toBe("2026-11-18T00:00:00.000Z");
    expect(isUnpaidTerminal(paidThrough, new Date(terminal.getTime() - 1))).toBe(false);
    expect(isUnpaidTerminal(paidThrough, terminal)).toBe(true);
    expect(isUnpaidTerminal(null, terminal)).toBe(false);
  });

  it("makes equality terminal for inactivity", () => {
    const deadline = inactivityDeadline(activated);
    expect(deadline.toISOString()).toBe("2026-11-11T00:00:00.000Z");
    expect(isInactivityDue(deadline, new Date(deadline.getTime() - 1))).toBe(false);
    expect(isInactivityDue(deadline, deadline)).toBe(true);
  });

  it("adds exactly 240 hours across a DST change in America/New_York", () => {
    const anchor = at("2026-11-01T00:00:00.000Z");
    expect(inactivityDeadline(anchor).getTime() - anchor.getTime()).toBe(240 * HOUR);
  });
});
