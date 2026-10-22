import type { VerifiedCalendarWindow } from "./ports.js";
import { describe, expect, it, vi } from "vitest";
import type { DatabaseClient } from "@propfirm/database";
import { ConfiguredForexFactoryJsonProvider } from "./infrastructure.js";
import {
  FakeEconomicCalendarProvider,
  EconomicCalendarIngestion,
  type EconomicCalendarPersistence,
  PostgresEconomicCalendarPersistence,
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

  it("persists a fetched calendar window with one batched upsert", async () => {
    const query = vi.fn((sql: string, parameters: readonly unknown[]) => {
      void sql;
      void parameters;
      return Promise.resolve({ rows: [], rowCount: 2 });
    });
    const persistence = new PostgresEconomicCalendarPersistence({
      query,
    } as unknown as DatabaseClient);
    const observedAt = new Date("2026-09-20T13:00:00.000Z");
    const events = [
      {
        provider: "FOREX_FACTORY" as const,
        providerEventId: "nfp",
        title: "NFP",
        currency: "USD",
        impact: "HIGH" as const,
        scheduledAt: new Date("2026-09-20T12:30:00.000Z"),
        status: "SCHEDULED",
        sourcePayloadHash: "hash-1",
      },
      {
        provider: "FOREX_FACTORY" as const,
        providerEventId: "cpi",
        title: "CPI",
        currency: "USD",
        impact: "HIGH" as const,
        scheduledAt: new Date("2026-09-21T12:30:00.000Z"),
        status: "SCHEDULED",
        sourcePayloadHash: "hash-2",
      },
    ];

    await expect(persistence.upsert(events, observedAt)).resolves.toBe(2);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0]?.[1]?.[2]).toEqual(["nfp", "cpi"]);
    expect(query.mock.calls[0]?.[1]?.[9]).toBe(observedAt);
  });
});

describe("verified calendar coverage", () => {
  const from = new Date("2026-10-12T00:00Z"),
    to = new Date("2026-10-19T00:00Z");
  const event = {
    providerEventId: "speech",
    title: "Chair Speaks",
    currency: "USD",
    impact: "HIGH",
    scheduledAt: "2026-10-14T12:30:00Z",
  };
  function ingestion(payload: unknown) {
    return new EconomicCalendarIngestion(
      {
        name: "FOREX_FACTORY",
        fetchWindow: () => Promise.resolve(payload as VerifiedCalendarWindow),
      },
      { upsert: vi.fn().mockResolvedValue(0) },
    );
  }
  const window = (events: unknown[]) => ({
    provider: "FOREX_FACTORY",
    complete: true,
    coverageFrom: from.toISOString(),
    coverageUntil: to.toISOString(),
    events,
  });
  it("accepts an explicitly complete empty window", async () => {
    await expect(ingestion(window([])).run(from, to)).resolves.toMatchObject({ accepted: 0 });
  });
  it.each([
    [],
    {},
    { ...window([]), complete: false },
    { ...window([]), coverageUntil: "2026-10-18T00:00:00Z" },
  ])("rejects unverified or partial provider coverage %j", async (payload) => {
    await expect(ingestion(payload).run(from, to)).rejects.toThrow("CALENDAR_COVERAGE_UNVERIFIED");
  });
  it.each([
    undefined,
    "",
    "2026-10-14T12:30:00",
    "not-a-date",
    "2026-02-30T12:00:00Z",
    "2026-10-14T24:00:00Z",
  ])("rejects a HIGH-impact speech without a reliable timestamp %s", async (scheduledAt) => {
    await expect(ingestion(window([{ ...event, scheduledAt }])).run(from, to)).rejects.toThrow();
  });
  it("deduplicates identical provider events", async () => {
    await expect(ingestion(window([event, event])).run(from, to)).resolves.toMatchObject({
      fetched: 2,
      accepted: 1,
    });
  });
  it("rejects conflicting duplicate schedules", async () => {
    await expect(
      ingestion(window([event, { ...event, scheduledAt: "2026-10-14T12:31:00Z" }])).run(from, to),
    ).rejects.toThrow("CALENDAR_CONFLICTING_DUPLICATE");
  });
  it("keeps a scheduled speech and explicit cancellation as genuine provider facts", async () => {
    await expect(
      ingestion(window([event, { ...event, providerEventId: "cancel", status: "CANCELLED" }])).run(
        from,
        to,
      ),
    ).resolves.toMatchObject({ accepted: 2 });
  });
  it("rejects events outside asserted coverage", async () => {
    await expect(
      ingestion(window([{ ...event, scheduledAt: "2026-11-01T12:30:00Z" }])).run(from, to),
    ).rejects.toThrow("CALENDAR_EVENT_OUTSIDE_COVERAGE");
  });
});

describe("FinanceCalendar feasibility containment", () => {
  // Event/attribution fields observed on the public /calendar endpoint on
  // 2026-10-16 UTC. This research shape has no verified coverage contract.
  const sample = {
    date: "2026-10-18",
    time_utc: "2026-10-19T02:00:00+00:00",
    time_et: "22:00",
    all_day: false,
    name: "China GDP",
    title: "China GDP October 2026",
    impact: "high",
    category: "economic-indicators",
    consensus: null,
    prior: "5.0% YoY",
    actual: null,
    url: "https://www.financecalendar.com/event/china-gdp-october-2026/",
  };
  it.each([
    ["populated", [sample]],
    ["empty", []],
  ] as const)(
    "rejects an HTTP-200 %s FinanceCalendar envelope before publication or withdrawal",
    async (_, events) => {
      const payload = {
        from: "2026-10-16",
        to: "2026-10-24",
        count: events.length,
        events,
        attribution: {
          source: "financecalendar.com",
          terms: "Free for any use with attribution: link to https://www.financecalendar.com",
          docs: "https://www.financecalendar.com/api/",
        },
      };
      const request = vi.fn(() =>
        Promise.resolve(
          new Response(JSON.stringify(payload), {
            status: 200,
            headers: { "content-type": "application/json; charset=UTF-8" },
          }),
        ),
      );
      const verify = vi.fn(),
        upsert = vi.fn();
      // Deliberately misconfigure the existing legacy adapter to prove that an
      // endpoint substitution cannot turn this public envelope into authority.
      const ingestion = new EconomicCalendarIngestion(
        new ConfiguredForexFactoryJsonProvider(
          "https://www.financecalendar.com/wp-json/fc/v1/calendar",
          request,
        ),
        { verify, upsert },
      );
      await expect(
        ingestion.run(new Date("2026-10-16T00:00:00Z"), new Date("2026-10-25T00:00:00Z")),
      ).rejects.toThrow("CALENDAR_COVERAGE_UNVERIFIED");
      expect(request).toHaveBeenCalledTimes(1);
      expect(verify).not.toHaveBeenCalled();
      expect(upsert).not.toHaveBeenCalled();
    },
  );
});
