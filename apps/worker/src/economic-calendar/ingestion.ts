import type { EconomicCalendarPersistence, EconomicCalendarProvider } from "./ports.js";
import { type ProviderEconomicEvent, normalizeForexFactoryEvent } from "./domain.js";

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
      const window = await this.provider.fetchWindow(from, to);
      if (
        !window ||
        window.provider !== "FOREX_FACTORY" ||
        window.complete !== true ||
        !Array.isArray(window.events) ||
        typeof window.coverageFrom !== "string" ||
        typeof window.coverageUntil !== "string" ||
        !/(Z|[+-]\d{2}:\d{2})$/.test(window.coverageFrom) ||
        !/(Z|[+-]\d{2}:\d{2})$/.test(window.coverageUntil) ||
        Date.parse(window.coverageFrom) !== from.getTime() ||
        Date.parse(window.coverageUntil) !== to.getTime()
      )
        throw new TypeError("CALENDAR_COVERAGE_UNVERIFIED");
      const fetched = window.events;
      const normalized = fetched
        .map((event: ProviderEconomicEvent) => normalizeForexFactoryEvent(event))
        .filter((event) => event !== null);
      const unique = new Map<string, (typeof normalized)[number]>();
      for (const event of normalized) {
        if (event.scheduledAt < from || event.scheduledAt >= to)
          throw new TypeError("CALENDAR_EVENT_OUTSIDE_COVERAGE");
        const old = unique.get(event.providerEventId);
        if (old && old.sourcePayloadHash !== event.sourcePayloadHash)
          throw new TypeError("CALENDAR_CONFLICTING_DUPLICATE");
        unique.set(event.providerEventId, event);
      }
      const accepted = [...unique.values()];
      const changed = persistence.verify
        ? await persistence.verify(accepted, window)
        : await persistence.upsert(accepted, observedAt);
      return { fetched: fetched.length, accepted: accepted.length, changed };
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
