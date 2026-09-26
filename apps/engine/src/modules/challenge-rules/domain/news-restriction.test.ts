import { describe, expect, it } from "vitest";
import {
  NEWS_ACTION_TYPES,
  evaluateNewsRestriction,
  isNewsInstrumentRelevant,
  type NewsInstrumentRelevancePort,
  type NormalizedEconomicEventFact,
} from "./news-restriction.js";

const scheduledAt = new Date("2026-08-30T14:30:00.000Z");
const highEvent: NormalizedEconomicEventFact = {
  id: "event",
  provider: "test",
  providerEventId: "provider-event",
  title: "USD event",
  currency: "USD",
  impact: "HIGH",
  scheduledAt,
};
const none: NewsInstrumentRelevancePort = { isRelevant: () => false };
const forex = {
  kind: "FOREX",
  symbol: "EURUSD",
  baseCurrency: "EUR",
  quoteCurrency: "USD",
} as const;

describe("Challenge news restrictions", () => {
  it.each([
    [-180_001, "NOT_RESTRICTED"],
    [-180_000, "RESTRICTED"],
    [0, "RESTRICTED"],
    [180_000, "RESTRICTED"],
    [180_001, "NOT_RESTRICTED"],
  ] as const)("uses the inclusive three-minute window at %i", (offset, expected) => {
    expect(
      evaluateNewsRestriction({
        calendarAvailable: true,
        event: highEvent,
        occurredAt: new Date(scheduledAt.getTime() + offset),
        instrument: forex,
        mappedRelevance: none,
      }).type,
    ).toBe(expected);
  });

  it("restricts only HIGH impact", () => {
    expect(
      evaluateNewsRestriction({
        calendarAvailable: true,
        event: { ...highEvent, impact: "MEDIUM" },
        occurredAt: scheduledAt,
        instrument: forex,
        mappedRelevance: none,
      }),
    ).toEqual({ type: "NOT_RESTRICTED", reason: "IMPACT" });
  });

  it("returns an explicit unavailable state without choosing allow or deny", () => {
    expect(
      evaluateNewsRestriction({
        calendarAvailable: false,
        event: null,
        occurredAt: scheduledAt,
        instrument: forex,
        mappedRelevance: none,
      }),
    ).toEqual({ type: "CALENDAR_UNAVAILABLE" });
  });

  it("uses normalized Forex legs and explicit mappings for other instruments", () => {
    expect(isNewsInstrumentRelevant("USD", forex, none)).toBe(true);
    expect(
      isNewsInstrumentRelevant(
        "USD",
        { kind: "FOREX", symbol: "EURGBP", baseCurrency: "EUR", quoteCurrency: "GBP" },
        none,
      ),
    ).toBe(false);
    expect(isNewsInstrumentRelevant("USD", { kind: "MAPPED", symbol: "XAUUSD" }, none)).toBe(false);
    expect(
      isNewsInstrumentRelevant(
        "USD",
        { kind: "MAPPED", symbol: "XAUUSD" },
        {
          isRelevant: (currency, instrument) =>
            currency === "USD" && instrument.symbol === "XAUUSD",
        },
      ),
    ).toBe(true);
  });

  it("exposes only the seven canonical actions", () => {
    expect(NEWS_ACTION_TYPES).toEqual([
      "OPEN_TRADE",
      "MANUAL_CLOSE",
      "MODIFY_SL_TP",
      "PLACE_PENDING",
      "CANCEL_PENDING",
      "PENDING_EXECUTION",
      "AUTOMATIC_SL_TP",
      "NEWS_WINDOW_ONSET",
    ]);
    expect(NEWS_ACTION_TYPES).not.toContain("MODIFY_PENDING");
  });
});
