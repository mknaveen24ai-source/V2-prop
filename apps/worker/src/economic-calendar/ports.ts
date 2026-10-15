import type { NormalizedEconomicEvent, ProviderEconomicEvent } from "./domain.js";

export interface EconomicCalendarProvider {
  readonly name: "FOREX_FACTORY";
  fetchWindow(from: Date, to: Date): Promise<readonly ProviderEconomicEvent[]>;
}

export interface EconomicCalendarPersistence {
  /** Production persistence holds ownership and writes on one transaction connection. */
  withOwnership?<Result>(
    operation: (persistence: EconomicCalendarPersistence) => Promise<Result>,
  ): Promise<Result | null>;
  upsert(events: readonly NormalizedEconomicEvent[], observedAt: Date): Promise<number>;
}
