import { readFileSync } from "node:fs";
import { createMetricsRegistry } from "@propfirm/shared/observability/node";
import { describe, expect, it } from "vitest";
import {
  BREACH_LATENCY_BUCKETS_SECONDS,
  BREACH_LIQUIDATION_BUCKETS_SECONDS,
  createBreachLatencyRecorder,
  registerEngineMetrics,
} from "./engine-metrics.js";

const read = (file: string): string => readFileSync(new URL(file, import.meta.url), "utf8");

describe("Engine metrics (O-01)", () => {
  function scrape(overrides: { ready?: boolean; connected?: boolean; issues?: number } = {}) {
    const registry = createMetricsRegistry("engine");
    registerEngineMetrics(registry, {
      runtime: {
        status: () => ({
          ready: overrides.ready ?? true,
          phase: overrides.ready === false ? "RECOVERY_FAILED" : "READY",
          reconciliationIssues: Array.from({ length: overrides.issues ?? 0 }),
        }),
        ownsRecoveryAuthority: true,
      },
      marketData: {
        status: () => ({
          provider: {
            connectionState: overrides.connected === false ? "RECONNECTING" : "CONNECTED",
          },
        }),
      },
      realtimeServer: { connectionCount: 7 },
      poolStatistics: () => ({ maximum: 8, total: 5, idle: 3, waiting: 0 }),
    });
    return registry.metrics();
  }

  it("reports readiness, phase, issues, authority, market data, WebSockets and pool use", async () => {
    const text = await scrape({ issues: 2 });
    for (const line of [
      'prop_venturas_engine_ready{service="engine"} 1',
      'prop_venturas_engine_phase{phase="READY",service="engine"} 1',
      'prop_venturas_engine_reconciliation_issues{service="engine"} 2',
      'prop_venturas_engine_owns_recovery_authority{service="engine"} 1',
      'prop_venturas_engine_market_data_connected{service="engine"} 1',
      'prop_venturas_engine_realtime_connections{service="engine"} 7',
      'prop_venturas_db_pool_connections{pool="main",state="idle",service="engine"} 3',
    ])
      expect(text).toContain(line);
  });

  it("reports not-ready and the failing phase", async () => {
    const text = await scrape({ ready: false, connected: false });
    expect(text).toContain('prop_venturas_engine_ready{service="engine"} 0');
    expect(text).toContain(
      'prop_venturas_engine_phase{phase="RECOVERY_FAILED",service="engine"} 1',
    );
    expect(text).toContain('prop_venturas_engine_market_data_connected{service="engine"} 0');
  });
});

describe("Engine breach latency (FI-03)", () => {
  const LATENCY = "prop_venturas_engine_breach_latency_seconds";
  const LIQUIDATION = "prop_venturas_engine_breach_liquidation_seconds";

  function setup() {
    const registry = createMetricsRegistry("engine");
    const recorder = createBreachLatencyRecorder(registry);
    return { registry, recorder };
  }

  function value(text: string, series: string): number {
    const found = text.split("\n").find((candidate) => candidate.startsWith(`${series} `));
    if (found === undefined) throw new Error(`missing series ${series}`);
    return Number(found.slice(series.length + 1));
  }

  const stageSeries = (name: string, stage: string, le?: string) =>
    `${LATENCY}_${name}{${le === undefined ? "" : `le="${le}",`}service="engine",stage="${stage}"}`;

  it("exposes both stages and the liquidation series at zero before any breach", async () => {
    const text = await setup().registry.metrics();
    for (const stage of ["detected", "disabled"]) {
      expect(value(text, stageSeries("count", stage))).toBe(0);
      expect(value(text, stageSeries("sum", stage))).toBe(0);
      expect(value(text, stageSeries("bucket", stage, "+Inf"))).toBe(0);
    }
    expect(value(text, `${LIQUIDATION}_count{service="engine"}`)).toBe(0);
  });

  it("uses bucket edges at the 1 s baseline and the 2 s alert threshold", async () => {
    expect(BREACH_LATENCY_BUCKETS_SECONDS).toContain(1);
    expect(BREACH_LATENCY_BUCKETS_SECONDS).toContain(2);
    expect(BREACH_LATENCY_BUCKETS_SECONDS[0]).toBe(0.05);
    expect(BREACH_LATENCY_BUCKETS_SECONDS.at(-1)).toBe(10);
    const text = await setup().registry.metrics();
    const edges = text
      .split("\n")
      .filter((line) => line.startsWith(`${LATENCY}_bucket{`) && line.includes('stage="disabled"'))
      .map((line) => /le="([^"]+)"/.exec(line)?.[1]);
    expect(edges).toEqual([...BREACH_LATENCY_BUCKETS_SECONDS.map(String), "+Inf"]);
    expect(BREACH_LIQUIDATION_BUCKETS_SECONDS).toContain(2);
  });

  it("observes detected and disabled once from the accepted tick's receive time", async () => {
    const { registry, recorder } = setup();
    recorder.record({ tickReceivedAtMs: 10_000, detectedAtMs: 10_200, disabledAtMs: 10_900 });
    const text = await registry.metrics();
    expect(value(text, stageSeries("count", "detected"))).toBe(1);
    expect(value(text, stageSeries("sum", "detected"))).toBeCloseTo(0.2, 9);
    expect(value(text, stageSeries("bucket", "detected", "0.25"))).toBe(1);
    expect(value(text, stageSeries("bucket", "detected", "0.1"))).toBe(0);
    expect(value(text, stageSeries("count", "disabled"))).toBe(1);
    expect(value(text, stageSeries("sum", "disabled"))).toBeCloseTo(0.9, 9);
    expect(value(text, stageSeries("bucket", "disabled", "0.75"))).toBe(0);
    expect(value(text, stageSeries("bucket", "disabled", "1"))).toBe(1);
  });

  it("puts a commit slower than 2 s above the 2 s bucket", async () => {
    const { registry, recorder } = setup();
    recorder.record({ tickReceivedAtMs: 0, detectedAtMs: 100, disabledAtMs: 2_600 });
    const text = await registry.metrics();
    expect(value(text, stageSeries("bucket", "disabled", "2"))).toBe(0);
    expect(value(text, stageSeries("bucket", "disabled", "3"))).toBe(1);
  });

  it("measures a retained breach from when it was first known and skips the detected stage", async () => {
    const { registry, recorder } = setup();
    // Seen at t=1 s while risk was unavailable; claimed on the tick received at t=5 s.
    recorder.record({ tickReceivedAtMs: 5_000, detectedAtMs: 1_000, disabledAtMs: 5_300 });
    const text = await registry.metrics();
    expect(value(text, stageSeries("count", "detected"))).toBe(0);
    expect(value(text, stageSeries("count", "disabled"))).toBe(1);
    expect(value(text, stageSeries("sum", "disabled"))).toBeCloseTo(4.3, 9);
    expect(value(text, stageSeries("bucket", "disabled", "5"))).toBe(1);
    expect(value(text, stageSeries("bucket", "disabled", "3"))).toBe(0);
  });

  it("clamps a backwards clock to zero and drops samples that are not finite", async () => {
    const { registry, recorder } = setup();
    recorder.record({ tickReceivedAtMs: 9_000, detectedAtMs: 9_100, disabledAtMs: 8_000 });
    recorder.record({ tickReceivedAtMs: Number.NaN, detectedAtMs: 1, disabledAtMs: 2 });
    recorder.record({ tickReceivedAtMs: 1, detectedAtMs: Number.NaN, disabledAtMs: 2 });
    recorder.record({ tickReceivedAtMs: 1, detectedAtMs: 1, disabledAtMs: Number.NaN });
    const text = await registry.metrics();
    expect(value(text, stageSeries("count", "disabled"))).toBe(1);
    expect(value(text, stageSeries("sum", "disabled"))).toBe(0);
    expect(value(text, stageSeries("count", "detected"))).toBe(1);
  });

  it("records breach to flat from the durable detection time", async () => {
    const { registry, recorder } = setup();
    recorder.recordLiquidation({ riskBreachId: "b-1", detectedAtMs: 1_000, flatAtMs: 3_500 });
    recorder.recordLiquidation({ riskBreachId: "b-2", detectedAtMs: 1_000, flatAtMs: Number.NaN });
    const text = await registry.metrics();
    expect(value(text, `${LIQUIDATION}_count{service="engine"}`)).toBe(1);
    expect(value(text, `${LIQUIDATION}_sum{service="engine"}`)).toBeCloseTo(2.5, 9);
    expect(value(text, `${LIQUIDATION}_bucket{le="2",service="engine"}`)).toBe(0);
    expect(value(text, `${LIQUIDATION}_bucket{le="3",service="engine"}`)).toBe(1);
  });

  it("never labels a series with an account, breach or tick identifier", async () => {
    const { registry, recorder } = setup();
    recorder.record({ tickReceivedAtMs: 0, detectedAtMs: 1, disabledAtMs: 2 });
    recorder.recordLiquidation({ riskBreachId: "b-1", detectedAtMs: 1, flatAtMs: 2 });
    const text = await registry.metrics();
    const labels = new Set(
      text
        .split("\n")
        .filter((line) => line.startsWith("prop_venturas_engine_breach_"))
        .flatMap((line) => [...line.matchAll(/(\w+)="/g)].map((match) => match[1])),
    );
    expect([...labels].sort()).toEqual(["le", "service", "stage"]);
  });
});

describe("Engine crash handlers (R-02)", () => {
  it("main.ts imports ./crash-handlers.js before every other import", () => {
    const imports = [
      ...read("./main.ts").matchAll(/^import\s+(?:[^"']*?from\s+)?["']([^"']+)["'];/gms),
    ];
    expect(imports[0]?.[1]).toBe("./crash-handlers.js");
  });

  it("crash-handlers.ts installs the shared handlers for the engine service", () => {
    expect(read("./crash-handlers.ts")).toMatch(/installProcessCrashHandlers\("engine"\)/);
  });

  it("main.ts exposes metrics only through the internal listener on config.metricsPort", () => {
    const main = read("./main.ts");
    expect(main).toMatch(
      /startInternalListener\(\{\s*registry: metricsRegistry,\s*port: config\.metricsPort/,
    );
  });
});
