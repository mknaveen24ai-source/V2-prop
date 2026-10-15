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
    const ingest = async (persistence: EconomicCalendarPersistence) => {
      const fetched = await this.provider.fetchWindow(from, to);
      const normalized = fetched
        .map((event) => normalizeForexFactoryEvent(event))
        .filter((event) => event !== null);
      const changed = await persistence.upsert(normalized, observedAt);
      return { fetched: fetched.length, accepted: normalized.length, changed };
    };
    return this.persistence.withOwnership === undefined
      ? ingest(this.persistence)
      : ((await this.persistence.withOwnership(ingest)) ?? { fetched: 0, accepted: 0, changed: 0 });
  }
}

export class EconomicCalendarScheduler {
  #timer: NodeJS.Timeout | null = null;
  #running = false;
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
      if (this.#running) return;
      this.#running = true;
      const now = new Date();
      void this.ingestion
        .run(new Date(now.getTime() - 86_400_000), new Date(now.getTime() + 7 * 86_400_000))
        .catch(() => console.error("ECONOMIC_CALENDAR_INGESTION_FAILED"))
        .finally(() => {
          this.#running = false;
        });
    };
    run();
    this.#timer = setInterval(run, this.intervalMs);
  }
  stop(): void {
    if (this.#timer !== null) clearInterval(this.#timer);
    this.#timer = null;
  }
}
