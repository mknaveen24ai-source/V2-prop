import {
  registerGauges,
  registerPoolMetrics,
  type MetricsRegistry,
  type PoolStatistics,
} from "@propfirm/shared/observability/node";

/** The slice of the Engine's runtime the metrics read. All reads are cheap and synchronous. */
export interface EngineMetricsSources {
  readonly runtime: {
    status(): {
      readonly ready: boolean;
      readonly phase: string;
      readonly reconciliationIssues: readonly unknown[];
    };
    readonly ownsRecoveryAuthority: boolean;
  };
  readonly marketData: {
    status(): { readonly provider: { readonly connectionState: string } };
  };
  readonly realtimeServer: { readonly connectionCount: number };
  readonly poolStatistics: () => PoolStatistics;
}

/**
 * O-01: Engine gauges, read on scrape: readiness (authoritative command service with mandatory
 * recovery complete), lifecycle phase, reconciliation issues, recovery authority, market-data
 * connection, WebSocket connections and DB pool use. Breach latency is not exposed: no Engine
 * instrumentation exists (perf/breach-latency.mjs measures it from outside).
 */
export function registerEngineMetrics(
  registry: MetricsRegistry,
  sources: EngineMetricsSources,
): void {
  registerPoolMetrics(registry, { main: sources.poolStatistics });
  registerGauges(registry, [
    {
      name: "prop_venturas_engine_ready",
      help: "1 when the Engine is the authoritative command service with mandatory recovery complete.",
      collect: () => (sources.runtime.status().ready ? 1 : 0),
    },
    {
      name: "prop_venturas_engine_phase",
      help: "The Engine lifecycle phase: 1 on the current phase's series.",
      labelNames: ["phase"],
      collect: () => [{ value: 1, labels: { phase: sources.runtime.status().phase } }],
    },
    {
      name: "prop_venturas_engine_reconciliation_issues",
      help: "Accounts the Engine has quarantined with an unresolved reconciliation issue.",
      collect: () => sources.runtime.status().reconciliationIssues.length,
    },
    {
      name: "prop_venturas_engine_owns_recovery_authority",
      help: "1 while this instance holds single-Engine ownership.",
      collect: () => (sources.runtime.ownsRecoveryAuthority ? 1 : 0),
    },
    {
      name: "prop_venturas_engine_market_data_connected",
      help: "1 while the market-data provider is connected.",
      collect: () => (sources.marketData.status().provider.connectionState === "CONNECTED" ? 1 : 0),
    },
    {
      name: "prop_venturas_engine_realtime_connections",
      help: "Open trader WebSocket connections.",
      collect: () => sources.realtimeServer.connectionCount,
    },
  ]);
}
