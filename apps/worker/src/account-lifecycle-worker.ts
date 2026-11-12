import type {
  AccountLifecycleApiClient,
  AccountLifecycleSweepSummary,
} from "./account-lifecycle-api.client.js";
import { InFlightTracker } from "./in-flight.js";

/**
 * Staged (PV-ROLLING-MODEL-002 Phase 3) and not started by main.ts until Phase 9. It receives no
 * database client, so it cannot contain trading-state SQL (R06): the API owns every transition.
 */
export class AccountLifecycleWorker {
  #timer: ReturnType<typeof setInterval> | undefined;
  #running = false;
  #stopping = false;
  readonly #inFlight = new InFlightTracker();

  constructor(
    private readonly client: AccountLifecycleApiClient,
    private readonly intervalMilliseconds = 60_000,
  ) {}

  /** R-09: set by `startLoop`; called after each completed run. */
  onTick: () => void = () => undefined;

  start(): void {
    if (this.#timer !== undefined) return;
    this.#stopping = false;
    this.#timer = setInterval(
      () => void this.runOnce().catch(() => console.error("ACCOUNT_LIFECYCLE_WORKER_FAILED")),
      this.intervalMilliseconds,
    );
  }

  /** Stops scheduling, starts no further batch, and resolves once the running batch ends. */
  async stop(): Promise<void> {
    this.#stopping = true;
    if (this.#timer !== undefined) clearInterval(this.#timer);
    this.#timer = undefined;
    await this.#inFlight.drain();
  }

  /** Repeats the sweep while the API reports more due work, for at most `maxBatches` calls. */
  runOnce(limit = 50, maxBatches = 5): Promise<AccountLifecycleSweepSummary[]> {
    return this.#inFlight.track(this.#runOnce(limit, maxBatches));
  }

  async #runOnce(limit: number, maxBatches: number): Promise<AccountLifecycleSweepSummary[]> {
    if (this.#running) return [];
    this.#running = true;
    const summaries: AccountLifecycleSweepSummary[] = [];
    try {
      while (summaries.length < maxBatches && !this.#stopping) {
        const summary = await this.client.sweep(limit);
        summaries.push(summary);
        if (summary.maxLagSeconds !== null)
          console.info("ACCOUNT_LIFECYCLE_LAG_SECONDS", summary.maxLagSeconds);
        if (!summary.more) break;
      }
      this.onTick();
      return summaries;
    } finally {
      this.#running = false;
    }
  }
}
