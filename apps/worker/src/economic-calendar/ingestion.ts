import type { EconomicCalendarPersistence, EconomicCalendarProvider } from "./ports.js";
import { normalizeForexFactoryEvent } from "./domain.js";

export class EconomicCalendarIngestion {
  constructor(
    private readonly provider: EconomicCalendarProvider,
    private readonly persistence: EconomicCalendarPersistence,
  ) {}

  async run(
    from: Date,
    to: Date,
    observedAt = new Date(),
  ): Promise<{ fetched: number; accepted: number; changed: number }> {
    if (to.getTime() <= from.getTime())
      throw new RangeError("Calendar ingestion window must be increasing");
    const fetched = await this.provider.fetchWindow(from, to);
    const normalized = fetched
      .map((event) => normalizeForexFactoryEvent(event))
      .filter((event) => event !== null);
    const changed = await this.persistence.upsert(normalized, observedAt);
    return { fetched: fetched.length, accepted: normalized.length, changed };
  }
}

export class EconomicCalendarScheduler {
  #timer: NodeJS.Timeout | null = null;
  constructor(
    private readonly ingestion: EconomicCalendarIngestion,
    private readonly intervalMs: number,
  ) {
    if (!Number.isSafeInteger(intervalMs) || intervalMs < 1_000)
      throw new RangeError("Calendar interval is invalid");
  }
  start(): void {
    if (this.#timer !== null) return;
    const run = () => {
      const now = new Date();
      void this.ingestion.run(
        new Date(now.getTime() - 86_400_000),
        new Date(now.getTime() + 7 * 86_400_000),
      );
    };
    run();
    this.#timer = setInterval(run, this.intervalMs);
  }
  stop(): void {
    if (this.#timer !== null) clearInterval(this.#timer);
    this.#timer = null;
  }
}
