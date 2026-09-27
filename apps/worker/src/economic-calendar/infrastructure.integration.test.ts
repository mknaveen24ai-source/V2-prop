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
});
