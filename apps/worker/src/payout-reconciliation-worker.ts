import { internalServiceAuthorization } from "@propfirm/shared/auth";
import { InFlightTracker } from "./in-flight.js";

interface ReconciliationResult {
  readonly data: Readonly<{
    claimed: number;
    matched: number;
    mismatched: number;
    pending: number;
    sourceUnavailable: number;
    skipped: number;
    failed: number;
  }>;
}

/**
 * P-02 (D-45): triggers the API's on-chain check of paid payouts. The API holds the payout
 * destination cipher and the chain adapters; the Worker only supplies the schedule. A mismatch is
 * raised by the API (risk flag + alert metric), not here.
 */
export class PayoutReconciliationWorker {
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private stopping = false;
  private readonly inFlight = new InFlightTracker();

  constructor(
    private readonly apiBaseUrl: string,
    private readonly authSecret: string,
    private readonly timeoutMilliseconds: number,
    private readonly intervalMilliseconds: number,
    private readonly fetchImplementation: typeof fetch = fetch,
  ) {}

  /** R-09: set by `startLoop`; called after each completed run. */
  onTick: () => void = () => undefined;

  start(): void {
    if (this.timer !== null) return;
    this.stopping = false;
    void this.tick();
    this.timer = setInterval(() => void this.tick(), this.intervalMilliseconds);
  }

  /** R-03: stops scheduling and resolves once an in-progress API call has finished (bounded by
   * the request timeout, which also aborts it). */
  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    await this.inFlight.drain();
  }

  /** One reconciliation call; `stop()` waits for it. */
  private tick(): Promise<void> {
    return this.inFlight.track(this.runTick());
  }

  private async runTick(): Promise<void> {
    if (this.running || this.stopping) return;
    this.running = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMilliseconds);
    try {
      const response = await this.fetchImplementation(
        `${this.apiBaseUrl}/internal/payouts/reconcile`,
        {
          method: "POST",
          headers: { authorization: internalServiceAuthorization(this.authSecret) },
          signal: controller.signal,
        },
      );
      if (!response.ok)
        throw new Error(`Payout reconciliation failed with HTTP ${response.status}`);
      const result = (await response.json()) as ReconciliationResult;
      console.info(
        JSON.stringify({
          event: "payout_reconciliation_completed",
          ...result.data,
        }),
      );
      this.onTick();
    } catch (error: unknown) {
      console.error(
        JSON.stringify({
          event: "payout_reconciliation_failed",
          error: error instanceof Error ? error.name : "UnknownError",
        }),
      );
    } finally {
      clearTimeout(timeout);
      this.running = false;
    }
  }
}
