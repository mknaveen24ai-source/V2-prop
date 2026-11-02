// FI-03: what the risk module reports about how fast a breach was acted on. The risk module
// only emits plain samples (epoch milliseconds from the Engine clock); the Engine's metrics
// layer (`engine-metrics.ts`) turns them into histograms. Observability is best-effort: a
// sink that throws can never fail a claim or a liquidation.

/**
 * One tick-path breach claim, observed per account the moment its claim transaction has
 * committed and the hot state reads BREACH_PROCESSING (new orders are refused from here on).
 * Emitted only by `LiveRiskService.onAcceptedTick`; settlement, published-rule reevaluation and
 * late claims never report.
 */
export interface BreachLatencySample {
  /** Engine-clock receive time of the accepted tick that triggered the work (`receivedTimestamp`). */
  readonly tickReceivedAtMs: number;
  /**
   * When the breach decision was reached. Equals the claim's `detectedAt` on the inline path;
   * on the retained path (a breach seen while risk was unavailable and claimed on a later tick)
   * it is the earlier observation time, so it precedes `tickReceivedAtMs`.
   */
  readonly detectedAtMs: number;
  /** Engine clock read right after the claim returned (post-commit, post hot-state flip). */
  readonly disabledAtMs: number;
}

export type BreachLatencySink = (sample: BreachLatencySample) => void;

/**
 * One breach whose account is flat: every position closed and every order cancelled by
 * `ChallengeBreachRecoveryService`. Measured from the durable claim's `detectedAt`, because that
 * survives a restart; the tick receive time does not.
 */
export interface BreachLiquidationSample {
  readonly riskBreachId: string;
  readonly detectedAtMs: number;
  readonly flatAtMs: number;
}

export type BreachLiquidationSink = (sample: BreachLiquidationSample) => void;

export interface BreachLatencyDependencies {
  /** Optional, best-effort observation of tick-path breach claims (FI-03). */
  readonly onBreachLatency?: BreachLatencySink;
}
