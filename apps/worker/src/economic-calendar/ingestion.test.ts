import type { VerifiedCalendarWindow } from "./ports.js";
import { describe, expect, it, vi } from "vitest";
import type { DatabaseClient } from "@propfirm/database";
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
