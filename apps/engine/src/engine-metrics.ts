import {
  registerGauges,
  registerHistogram,
  registerPoolMetrics,
  type MetricsRegistry,
  type PoolStatistics,
} from "@propfirm/shared/observability/node";
import type {
  BreachLatencySample,
  BreachLiquidationSample,
} from "./modules/risk/application/breach-latency.js";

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
 * connection, WebSocket connections and DB pool use. Breach latency (FI-03) is recorded
 * separately by `createBreachLatencyRecorder`.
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

// --- FI-03: breach latency ---------------------------------------------------------------------

/**
 * Edges at 1 s (the Phase 02 decision-time baseline) and 2 s (the D-64 alert threshold) so the
 * alert's `histogram_quantile` does not interpolate across the threshold.
 */
export const BREACH_LATENCY_BUCKETS_SECONDS = [
  0.05, 0.1, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 5, 10,
] as const;

/** Breach to flat includes the 2 s recovery poll and one close per position, so it runs longer. */
export const BREACH_LIQUIDATION_BUCKETS_SECONDS = [
  0.5, 1, 2, 3, 5, 10, 20, 30, 60, 120, 300,
] as const;

const BREACH_STAGES = ["detected", "disabled"] as const;
type BreachStage = (typeof BREACH_STAGES)[number];

export interface BreachLatencyRecorder {
  /** One tick-path breach claim (called by `LiveRiskService` after the claim committed). */
  record(sample: BreachLatencySample): void;
  /** One breach whose account became flat (called by `ChallengeBreachRecoveryService`). */
  recordLiquidation(sample: BreachLiquidationSample): void;
}

/**
 * FI-03 (D-64): `prop_venturas_engine_breach_latency_seconds{stage}` and
 * `prop_venturas_engine_breach_liquidation_seconds`. All series are created at 0 so Prometheus
 * `increase()` sees the first (rare) breach; the only label is the two-value `stage`.
 *
 * - `detected`: accepted tick received -> breach decision timestamp (queue + fan-out wait).
 * - `disabled`: accepted tick received -> the durable breach claim has committed and the account
 *   is BREACH_PROCESSING (orders refused). The alert watches this stage.
 * - liquidation: durable `risk_breaches.detected_at` -> the account is flat (positions closed,
 *   orders cancelled). tick -> flat is therefore detected + liquidation.
 *
 * A retained breach (seen while risk was unavailable, claimed on a later tick) is measured from
 * when it was first known, never from the later tick, so the delay is not hidden; it has no
 * `detected` sample because its decision predates the tick being processed.
 */
export function createBreachLatencyRecorder(registry: MetricsRegistry): BreachLatencyRecorder {
  const latency = registerHistogram<"stage">(registry, {
    name: "prop_venturas_engine_breach_latency_seconds",
    help:
      "Seconds from the accepted tick's receive time to a breach stage: detected = breach decision " +
      "timestamp, disabled = durable breach claim committed and the account refuses new orders.",
    labelNames: ["stage"],
    buckets: BREACH_LATENCY_BUCKETS_SECONDS,
    zeroLabels: BREACH_STAGES.map((stage: BreachStage) => ({ stage })),
  });
  const liquidation = registerHistogram(registry, {
    name: "prop_venturas_engine_breach_liquidation_seconds",
    help:
      "Seconds from a breach's durable detection time (risk_breaches.detected_at) until the " +
      "account is flat: every position closed and every order cancelled.",
    buckets: BREACH_LIQUIDATION_BUCKETS_SECONDS,
    zeroLabels: [{}],
  });
  return {
    record(sample) {
      const { tickReceivedAtMs, detectedAtMs, disabledAtMs } = sample;
      if (![tickReceivedAtMs, detectedAtMs, disabledAtMs].every(Number.isFinite)) return;
      // Retained path: the decision predates this tick, so measure from when it was first known.
      const origin = Math.min(tickReceivedAtMs, detectedAtMs);
      latency.observe({ stage: "disabled" }, (disabledAtMs - origin) / 1_000);
      if (detectedAtMs >= tickReceivedAtMs)
        latency.observe({ stage: "detected" }, (detectedAtMs - tickReceivedAtMs) / 1_000);
    },
    recordLiquidation(sample) {
      if (![sample.detectedAtMs, sample.flatAtMs].every(Number.isFinite)) return;
      liquidation.observe({}, (sample.flatAtMs - sample.detectedAtMs) / 1_000);
    },
  };
}
