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
