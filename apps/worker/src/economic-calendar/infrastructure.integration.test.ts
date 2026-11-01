import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { expect, it } from "vitest";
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

it("MANUAL-NEWS-001 rejects an old Worker after atomic manual-authority cutover", async () => {
  const database = await createIsolatedTestDatabase({
    authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
    migrationsFolder,
  });
  try {
    let fetched = false;
    const ingestion = new EconomicCalendarIngestion(
      {
        name: "FOREX_FACTORY",
        fetchWindow: () => {
          fetched = true;
          return Promise.reject(new Error("Must not fetch a retired feed"));
        },
      },
      new PostgresEconomicCalendarPersistence(database.client),
    );
    await expect(
      ingestion.run(new Date("2026-10-13T00:00:00Z"), new Date("2026-10-21T00:00:00Z")),
    ).rejects.toThrow("NEWS_EXTERNAL_PROVIDER_RETIRED");
    expect(fetched).toBe(false);
    await expect(
      new PostgresEconomicCalendarPersistence(database.client).upsert(
        [event("retired", "Synthetic retired event", "retired")],
        NOW,
      ),
    ).rejects.toThrow("NEWS_EXTERNAL_PROVIDER_RETIRED");
    expect((await database.client.query("SELECT * FROM economic_events", [])).rows).toEqual([]);
  } finally {
    await database.close();
    await database.destroy();
  }
}, 30000);
