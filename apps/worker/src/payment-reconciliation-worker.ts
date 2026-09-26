import { internalServiceAuthorization } from "@propfirm/shared/auth";

interface ReconciliationResult {
  readonly data: Readonly<{ claimed: number; succeeded: number; failed: number }>;
}

export class PaymentReconciliationWorker {
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;

  constructor(
    private readonly apiBaseUrl: string,
    private readonly authSecret: string,
    private readonly timeoutMilliseconds: number,
    private readonly intervalMilliseconds: number,
    private readonly fetchImplementation: typeof fetch = fetch,
  ) {}

  start(): void {
    if (this.timer !== null) return;
    void this.tick();
    this.timer = setInterval(() => void this.tick(), this.intervalMilliseconds);
  }

  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  private async tick(): Promise<void> {
    if (this.running) return;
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
