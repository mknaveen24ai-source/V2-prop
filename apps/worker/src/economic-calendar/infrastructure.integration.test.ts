import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { NormalizedEconomicEvent } from "./domain.js";
import { PostgresEconomicCalendarPersistence } from "./infrastructure.js";
import { EconomicCalendarIngestion } from "./ingestion.js";

const migrationsFolder = fileURLToPath(
  new URL("../../../../packages/database/src/migrations", import.meta.url),
);
const NOW = new Date("2026-09-26T12:00:00.000Z");

function event(id: string, title: string, hash: string): NormalizedEconomicEvent {
  return Object.freeze({
    provider: "FOREX_FACTORY",
    providerEventId: id,
    title,
    currency: "USD",
    impact: "HIGH",
    scheduledAt: new Date("2026-09-27T12:30:00.000Z"),
    status: "SCHEDULED",
    sourcePayloadHash: hash,
  });
}

describe("economic calendar batch persistence against PostgreSQL", () => {
  let database: IsolatedTestDatabase;

  beforeAll(async () => {
    const config = loadDatabaseToolingConfig();
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(config),
      migrationsFolder,
    });
  }, 30_000);

  beforeEach(async () => resetDatabaseTables(database));

  afterAll(async () => {
    if (database !== undefined) {
      await database.close();
      await database.destroy();
    }
  }, 30_000);

  it("inserts and updates a feed window in one idempotent statement", async () => {
    const persistence = new PostgresEconomicCalendarPersistence(database.client);
    const initial = [event("nfp", "NFP", "hash-1"), event("cpi", "CPI", "hash-2")];

    await expect(persistence.upsert(initial, NOW)).resolves.toBe(2);
    await expect(persistence.upsert(initial, NOW)).resolves.toBe(0);
    await expect(
      persistence.upsert([event("nfp", "Nonfarm Payrolls", "hash-3")], NOW),
    ).resolves.toBe(1);

    const stored = await database.client.query<{ provider_event_id: string; title: string }>(
      "SELECT provider_event_id,title FROM economic_events ORDER BY provider_event_id",
      [],
    );
    expect(stored.rows).toEqual([
      { provider_event_id: "cpi", title: "CPI" },
      { provider_event_id: "nfp", title: "Nonfarm Payrolls" },
    ]);
  });
  it("allows one overlapping ingestion owner and releases ownership after a failed fetch", async () => {
    let entered!: () => void;
    let resume!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const blocked = new Promise<void>((resolve) => {
      resume = resolve;
    });
    let fetched = 0;
    const persistence = new PostgresEconomicCalendarPersistence(database.client);
    const provider = {
      name: "FOREX_FACTORY" as const,
      async fetchWindow() {
        fetched += 1;
        entered();
        await blocked;
        throw new Error("PROVIDER_UNAVAILABLE");
      },
    };
    const first = new EconomicCalendarIngestion(provider, persistence).run(
      NOW,
      new Date(NOW.getTime() + 86400000),
    );
    // Attach rejection immediately; no unhandled rejection while the contender runs.
    const failed = expect(first).rejects.toThrow("PROVIDER_UNAVAILABLE");
    await started;
    try {
      await expect(
        new EconomicCalendarIngestion(provider, persistence).run(
          NOW,
          new Date(NOW.getTime() + 86400000),
        ),
      ).resolves.toEqual({ fetched: 0, accepted: 0, changed: 0 });
      expect(fetched).toBe(1);
    } finally {
      resume();
    }
    await failed;
    const next = new EconomicCalendarIngestion(
      { name: "FOREX_FACTORY", fetchWindow: () => Promise.resolve([]) },
      persistence,
    );
    await expect(next.run(NOW, new Date(NOW.getTime() + 86400000))).resolves.toEqual({
      fetched: 0,
      accepted: 0,
      changed: 0,
    });
    // A returned empty feed still owns a live transaction. Direct contenders cannot acquire it.
    await persistence.withOwnership(async () => {
      await expect(
        persistence.withOwnership(() => Promise.resolve("unexpected")),
      ).resolves.toBeNull();
    });
  });
});
