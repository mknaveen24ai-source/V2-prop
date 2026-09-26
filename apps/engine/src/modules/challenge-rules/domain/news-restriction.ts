export const NEWS_RESTRICTION_WINDOW_MS = 3 * 60 * 1_000;

export const NEWS_ACTION_TYPES = [
  "OPEN_TRADE",
  "MANUAL_CLOSE",
  "MODIFY_SL_TP",
  "PLACE_PENDING",
  "CANCEL_PENDING",
  "PENDING_EXECUTION",
  "AUTOMATIC_SL_TP",
  "NEWS_WINDOW_ONSET",
] as const;

export type NewsActionType = (typeof NEWS_ACTION_TYPES)[number];

export interface NormalizedEconomicEventFact {
  readonly id: string;
  readonly provider: string;
  readonly providerEventId: string;
  readonly title: string;
  readonly currency: string;
  readonly impact: string;
  readonly scheduledAt: Date;
}

export type NewsInstrument =
  | {
      readonly kind: "FOREX";
      readonly symbol: string;
      readonly baseCurrency: string;
      readonly quoteCurrency: string;
    }
  | { readonly kind: "MAPPED"; readonly symbol: string };

export interface NewsInstrumentRelevancePort {
  isRelevant(
    eventCurrency: string,
    instrument: Extract<NewsInstrument, { kind: "MAPPED" }>,
  ): boolean;
}

export type NewsRestrictionEvaluation =
  | { readonly type: "CALENDAR_UNAVAILABLE" }
  | { readonly type: "NOT_RESTRICTED"; readonly reason: "IMPACT" | "WINDOW" | "INSTRUMENT" }
  | {
      readonly type: "RESTRICTED";
      readonly event: NormalizedEconomicEventFact;
      readonly windowStart: Date;
      readonly windowEnd: Date;
    };

function normalized(value: string): string {
  return value.trim().toUpperCase();
}

export function isNewsInstrumentRelevant(
  eventCurrency: string,
  instrument: NewsInstrument,
  mappedRelevance: NewsInstrumentRelevancePort,
): boolean {
  const currency = normalized(eventCurrency);
  if (instrument.kind === "FOREX") {
    return (
      currency === normalized(instrument.baseCurrency) ||
      currency === normalized(instrument.quoteCurrency)
    );
  }
  return mappedRelevance.isRelevant(currency, instrument);
}

export function evaluateNewsRestriction(input: {
  readonly calendarAvailable: boolean;
  readonly event: NormalizedEconomicEventFact | null;
  readonly occurredAt: Date;
  readonly instrument: NewsInstrument;
  readonly mappedRelevance: NewsInstrumentRelevancePort;
}): NewsRestrictionEvaluation {
  if (!input.calendarAvailable || input.event === null) return { type: "CALENDAR_UNAVAILABLE" };
  if (normalized(input.event.impact) !== "HIGH") {
    return { type: "NOT_RESTRICTED", reason: "IMPACT" };
  }
  const windowStart = new Date(input.event.scheduledAt.getTime() - NEWS_RESTRICTION_WINDOW_MS);
  const windowEnd = new Date(input.event.scheduledAt.getTime() + NEWS_RESTRICTION_WINDOW_MS);
  const occurred = input.occurredAt.getTime();
  if (occurred < windowStart.getTime() || occurred > windowEnd.getTime()) {
    return { type: "NOT_RESTRICTED", reason: "WINDOW" };
  }
  if (!isNewsInstrumentRelevant(input.event.currency, input.instrument, input.mappedRelevance)) {
    return { type: "NOT_RESTRICTED", reason: "INSTRUMENT" };
  }
  return { type: "RESTRICTED", event: input.event, windowStart, windowEnd };
}
