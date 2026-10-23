import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_HARNESS_SYMBOLS,
  HarnessMarketDataProvider,
  assertHarnessEnvironment,
  generateTicks,
  type HarnessTick,
  type TickPlan,
} from "./index.js";

const EURUSD = DEFAULT_HARNESS_SYMBOLS["EURUSD"]!;
const XAUUSD = DEFAULT_HARNESS_SYMBOLS["XAUUSD"]!;
const base: TickPlan = {
  seed: 42,
  symbols: [EURUSD, XAUUSD],
  scenario: "steady",
  steps: 400,
  startTime: "2026-01-05T08:00:00.000Z",
  intervalMs: 250,
};
const of = (ticks: readonly HarnessTick[], symbol: string) =>
  ticks.filter((tick) => tick.symbol === symbol);
const units = (value: string) => BigInt(value.replace(".", ""));
const bps = (from: string, to: string) =>
  (Math.abs(Number(units(to) - units(from))) / Number(units(from))) * 10_000;

describe("tick harness environment guard", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it.each(["local", "test"])("accepts APP_ENV=%s", (appEnv) => {
    expect(() => assertHarnessEnvironment({ APP_ENV: appEnv })).not.toThrow();
  });

  it.each([["production"], ["staging"], [""], [undefined]])("rejects APP_ENV=%s", (appEnv) => {
    expect(() => assertHarnessEnvironment(appEnv === undefined ? {} : { APP_ENV: appEnv })).toThrow(
      /refuses to load/,
    );
  });

  it.each(["production", "staging"])("refuses to load the module under APP_ENV=%s", async (env) => {
    vi.resetModules();
    vi.stubEnv("APP_ENV", env);
    await expect(import("./index.js")).rejects.toThrow(/Test harness refuses to load/);
    await expect(import("./provider.js")).rejects.toThrow(/Test harness refuses to load/);
  });
});

describe("tick harness scenarios", () => {
  it("is deterministic for a seed and changes with the seed", () => {
    expect(generateTicks(base)).toEqual(generateTicks(base));
    expect(generateTicks({ ...base, seed: 43 })).not.toEqual(generateTicks(base));
  });

  it("keeps each symbol's stream independent of the other symbols", () => {
    expect(of(generateTicks(base), "EURUSD")).toEqual(
      of(generateTicks({ ...base, symbols: [EURUSD] }), "EURUSD"),
    );
  });

  it("emits exact fixed-scale quotes with a constant spread and monotonic time", () => {
    const ticks = generateTicks(base);
    expect(ticks).toHaveLength(800);
    for (const tick of of(ticks, "EURUSD")) {
      expect(tick.bid).toMatch(/^\d+\.\d{5}$/);
      expect(units(tick.ask) - units(tick.bid)).toBe(10n);
    }
    for (const tick of of(ticks, "XAUUSD")) expect(tick.bid).toMatch(/^\d+\.\d{2}$/);
    const times = of(ticks, "EURUSD").map((tick) => Date.parse(tick.providerTimestamp));
    expect(times.every((time, i) => i === 0 || time - times[i - 1]! === 250)).toBe(true);
    expect(ticks[0]).toMatchObject({ bid: "1.08000", marketState: "OPEN" });
  });

  it("steady moves stay within the volatility bound", () => {
    const series = of(generateTicks(base), "EURUSD");
    for (let i = 1; i < series.length; i++)
      expect(bps(series[i - 1]!.bid, series[i]!.bid)).toBeLessThanOrEqual(2.01);
  });

  it("trend drifts in the configured direction", () => {
    const up = of(generateTicks({ ...base, scenario: "trend", trendBps: 1 }), "EURUSD");
    const down = of(generateTicks({ ...base, scenario: "trend", trendBps: -1 }), "EURUSD");
    expect(units(up.at(-1)!.bid)).toBeGreaterThan(units(up[0]!.bid));
    expect(units(down.at(-1)!.bid)).toBeLessThan(units(down[0]!.bid));
  });

  it("gap jumps by the configured basis points at the midpoint", () => {
    const series = of(generateTicks({ ...base, scenario: "gap", gapBps: -300 }), "EURUSD");
    expect(bps(series[199]!.bid, series[200]!.bid)).toBeCloseTo(300, 0);
    expect(units(series[200]!.bid)).toBeLessThan(units(series[199]!.bid));
  });

  it("spike reaches a breach level exactly, within the max step, then holds", () => {
    const plan: TickPlan = {
      ...base,
      scenario: "spike",
      steps: 40,
      target: { symbol: "EURUSD", bid: "0.97200" },
      maxStepBps: 500,
    };
    const series = of(generateTicks(plan), "EURUSD");
    const hit = series.findIndex((tick) => tick.bid === "0.97200");
    expect(hit).toBeGreaterThan(20);
    for (let i = 1; i < series.length; i++)
      expect(bps(series[i - 1]!.bid, series[i]!.bid)).toBeLessThanOrEqual(500);
    expect(series.slice(hit).every((tick) => tick.bid === "0.97200")).toBe(true);
    expect(of(generateTicks(plan), "XAUUSD")).toEqual(
      of(generateTicks(base), "XAUUSD").slice(0, 40),
    );
  });

  it("exact ramps to the limit value without overshooting and holds it", () => {
    const series = of(
      generateTicks({
        ...base,
        scenario: "exact",
        steps: 100,
        target: { symbol: "XAUUSD", bid: "2352" },
      }),
      "XAUUSD",
    );
    expect(series[50]!.bid).toBe("2352.00");
    for (let i = 1; i < series.length; i++)
      expect(units(series[i]!.bid)).toBeLessThanOrEqual(units(series[i - 1]!.bid));
    expect(series.slice(50).every((tick) => tick.bid === "2352.00")).toBe(true);
  });

  it("rejects invalid plans", () => {
    expect(() => generateTicks({ ...base, scenario: "spike" })).toThrow(/requires a target/);
    expect(() =>
      generateTicks({ ...base, scenario: "exact", target: { symbol: "GBPUSD", bid: "1" } }),
    ).toThrow(/not in symbols/);
    expect(() => generateTicks({ ...base, steps: 0 })).toThrow(/steps/);
    expect(() => generateTicks({ ...base, symbols: [EURUSD, EURUSD] })).toThrow(/unique/);
    expect(() =>
      generateTicks({ ...base, symbols: [{ symbol: "X", bid: "-1", spread: "0" }] }),
    ).toThrow(/decimal/);
    expect(() =>
      generateTicks({
        ...base,
        scenario: "exact",
        steps: 2,
        target: { symbol: "EURUSD", bid: "0.50000" },
      }),
    ).toThrow(/maxStepBps/);
  });
});

describe("harness market-data provider", () => {
  it("replays ticks through MarketDataProvider handlers and can re-stamp them live", async () => {
    const provider = new HarnessMarketDataProvider();
    const received: { symbol: string; bid: string; providerTimestamp: string | null }[] = [];
    provider.onTick((tick) => {
      received.push(tick);
    });
    await provider.subscribe(["EURUSD"]);
    await provider.connect();
    const ticks = generateTicks({ ...base, symbols: [EURUSD], steps: 3 });
    expect(await provider.play(ticks)).toBe(3);
    const now = new Date("2026-02-02T00:00:00.000Z");
    await provider.play(ticks.slice(0, 1), { live: true, now: () => now });
    expect(received.map((tick) => tick.bid)).toEqual([...ticks.map((t) => t.bid), ticks[0]!.bid]);
    expect(received.at(-1)!.providerTimestamp).toBe(now.toISOString());
    expect(provider.status().statistics).toBeDefined();
  });
});
