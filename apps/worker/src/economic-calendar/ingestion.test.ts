import { describe, expect, it } from "vitest";
import {
  FakeEconomicCalendarProvider,
  EconomicCalendarIngestion,
  type EconomicCalendarPersistence,
} from "./index.js";

describe("economic calendar ingestion", () => {
  it("normalizes UTC, filters non-HIGH events and delegates idempotent persistence", async () => {
    const stored: unknown[] = [];
    const persistence: EconomicCalendarPersistence = {
      upsert: (events) => {
        stored.push(...events);
        return Promise.resolve(events.length);
      },
    };
    const ingestion = new EconomicCalendarIngestion(
      new FakeEconomicCalendarProvider([
        {
          providerEventId: "nfp",
          title: "NFP",
          currency: "usd",
          impact: "high",
          scheduledAt: "2026-09-20T08:30:00-04:00",
        },
        {
          providerEventId: "low",
          title: "Minor",
          currency: "USD",
          impact: "LOW",
          scheduledAt: "2026-09-20T12:00:00Z",
        },
      ]),
      persistence,
    );
    expect(
      await ingestion.run(new Date("2026-09-20T00:00:00Z"), new Date("2026-09-21T00:00:00Z")),
    ).toEqual({ fetched: 2, accepted: 1, changed: 1 });
    expect(stored).toEqual([
      expect.objectContaining({
        provider: "FOREX_FACTORY",
        currency: "USD",
        impact: "HIGH",
        scheduledAt: new Date("2026-09-20T12:30:00Z"),
      }),
    ]);
  });
});
