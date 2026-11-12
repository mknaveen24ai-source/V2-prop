import { internalServiceAuthorization } from "@propfirm/shared/auth";
import { InFlightTracker } from "./in-flight.js";

interface ReconciliationResult {
  readonly data: Readonly<{ claimed: number; succeeded: number; failed: number }>;
}

export class PaymentReconciliationWorker {
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private stopping = false;
  private readonly inFlight = new InFlightTracker();

  constructor(
    private readonly apiBaseUrl: string,
    private readonly authSecret: string,
    /** Dedicated reconcile deadline (XR1-M3), not the generic internal request timeout. */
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
   * the request timeout, which also aborts it, and by the Worker shutdown timeout). */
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
        `${this.apiBaseUrl}/internal/payments/reconcile`,
        {
          method: "POST",
          headers: { authorization: internalServiceAuthorization(this.authSecret) },
          signal: controller.signal,
        },
      );
      if (!response.ok)
        throw new Error(`Payment reconciliation failed with HTTP ${response.status}`);
      const result = (await response.json()) as ReconciliationResult;
      console.info(
        JSON.stringify({
          event: "payment_reconciliation_completed",
          ...result.data,
        }),
      );
      this.onTick();
    } catch (error: unknown) {
      console.error(
        JSON.stringify({
          event: "payment_reconciliation_failed",
          error: error instanceof Error ? error.name : "UnknownError",
        }),
      );
    } finally {
      clearTimeout(timeout);
      this.running = false;
    }
  }
}
