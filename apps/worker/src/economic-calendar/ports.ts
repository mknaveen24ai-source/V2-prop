import type { NormalizedEconomicEvent, ProviderEconomicEvent } from "./domain.js";

export interface VerifiedCalendarWindow {
  readonly provider: "FOREX_FACTORY";
  readonly complete: true;
  readonly coverageFrom: string;
  readonly coverageUntil: string;
  readonly events: readonly ProviderEconomicEvent[];
}
export interface EconomicCalendarProvider {
  readonly name: "FOREX_FACTORY";
  fetchWindow(from: Date, to: Date): Promise<VerifiedCalendarWindow>;
}

export interface EconomicCalendarPersistence {
  /** Production persistence holds ownership and writes on one transaction connection. */
  withOwnership?<Result>(
    operation: (persistence: EconomicCalendarPersistence) => Promise<Result>,
  ): Promise<Result | null>;
  verify?(
    events: readonly NormalizedEconomicEvent[],
    window: VerifiedCalendarWindow,
  ): Promise<number>;
  upsert(events: readonly NormalizedEconomicEvent[], observedAt: Date): Promise<number>;
}
