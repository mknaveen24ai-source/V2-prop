import type { NormalizedEconomicEvent, ProviderEconomicEvent } from "./domain.js";

export interface EconomicCalendarProvider {
  readonly name: "FOREX_FACTORY";
  fetchWindow(from: Date, to: Date): Promise<readonly ProviderEconomicEvent[]>;
}

export interface EconomicCalendarPersistence {
  upsert(events: readonly NormalizedEconomicEvent[], observedAt: Date): Promise<number>;
}
