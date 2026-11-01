import { readFileSync } from "node:fs";
import { createMetricsRegistry } from "@propfirm/shared/observability/node";
import { describe, expect, it } from "vitest";
import { registerEngineMetrics } from "./engine-metrics.js";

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
