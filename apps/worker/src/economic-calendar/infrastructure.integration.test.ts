import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createHistoricalNewsTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
  type IsolatedTestDatabase,
  setDatabaseRiskClock,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { NormalizedEconomicEvent } from "./domain.js";
import { PostgresEconomicCalendarPersistence } from "./infrastructure.js";
import { FakeEconomicCalendarProvider } from "./infrastructure.js";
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

describe("Historical 0043 economic calendar batch persistence against PostgreSQL", () => {
  let database: IsolatedTestDatabase;

  beforeAll(async () => {
    const config = loadDatabaseToolingConfig();
    database = await createHistoricalNewsTestDatabase({
      authorization: authorizeDestructiveTestDatabase(config),
      migrationsFolder,
    });
  }, 30_000);

  beforeEach(async () => {
    await resetDatabaseTables(database);
    await setDatabaseRiskClock(database, NOW);
  });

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
      {
        name: "FOREX_FACTORY",
        fetchWindow: (from: Date, to: Date) =>
          Promise.resolve({
            provider: "FOREX_FACTORY",
            complete: true,
            coverageFrom: from.toISOString(),
            coverageUntil: to.toISOString(),
            events: [],
          }),
      },
      persistence,
    );
    await expect(
      next.run(new Date(NOW.getTime() - 86400000), new Date(NOW.getTime() + 86400000)),
    ).resolves.toEqual({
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
  it("publishes a verified empty window and leaves last verification unchanged on malformed HIGH schedules", async () => {
    const from = new Date(NOW.getTime() - 86400000),
      to = new Date(NOW.getTime() + 7 * 86400000);
    const persistence = new PostgresEconomicCalendarPersistence(database.client);
    await new EconomicCalendarIngestion(new FakeEconomicCalendarProvider([]), persistence).run(
      from,
      to,
    );
    const verified = (await database.client.query("SELECT * FROM calendar_authority", [])).rows[0]!;
    expect(verified).toMatchObject({
      verified: true,
      last_verified_at: NOW,
      coverage_from: from,
      coverage_until: to,
    });
    await expect(
      new EconomicCalendarIngestion(
        new FakeEconomicCalendarProvider([
          {
            providerEventId: "speech",
            title: "Chair speaks",
            currency: "USD",
            impact: "HIGH",
            scheduledAt: "",
          },
        ]),
        persistence,
      ).run(from, to),
    ).rejects.toThrow();
    const failed = (await database.client.query("SELECT * FROM calendar_authority", [])).rows[0]!;
    expect(failed).toMatchObject({
      verified: false,
      last_verified_at: NOW,
      last_error: "CALENDAR_SYNC_UNVERIFIED",
    });
    expect(
      (
        await database.client.query(
          "SELECT verified FROM calendar_sync_runs ORDER BY verified DESC",
          [],
        )
      ).rows,
    ).toEqual([{ verified: true }, { verified: false }]);
  });
  it("records reschedules, late discovery and cancellation without losing original windows", async () => {
    const from = new Date(NOW.getTime() - 86400000),
      to = new Date(NOW.getTime() + 7 * 86400000),
      persistence = new PostgresEconomicCalendarPersistence(database.client);
    const initial = {
      providerEventId: "speech",
      title: "Chair speaks",
      currency: "USD",
      impact: "HIGH",
      scheduledAt: new Date(NOW.getTime() + 60000).toISOString(),
    };
    for (const e of [
      initial,
      { ...initial, scheduledAt: new Date(NOW.getTime() + 120000).toISOString() },
      { ...initial, status: "CANCELLED" },
    ])
      await new EconomicCalendarIngestion(new FakeEconomicCalendarProvider([e]), persistence).run(
        from,
        to,
      );
    const revisions = (await database.client.query("SELECT * FROM economic_event_revisions", []))
      .rows;
    expect(revisions).toHaveLength(3);
    expect(revisions[0]?.["evidence"]).toMatchObject({
      discoveryLatencyMilliseconds: 120000,
      elapsedAtDiscovery: false,
    });
    expect(
      (await database.client.query("SELECT status FROM economic_events", [])).rows[0]?.["status"],
    ).toBe("CANCELLED");
  });
  it("withdraws a missing event only from a complete successfully verified replacement window", async () => {
    const from = new Date(NOW.getTime() - 86400000),
      to = new Date(NOW.getTime() + 7 * 86400000),
      persistence = new PostgresEconomicCalendarPersistence(database.client);
    await new EconomicCalendarIngestion(
      new FakeEconomicCalendarProvider([
        {
          providerEventId: "nfp",
          title: "NFP",
          currency: "USD",
          impact: "HIGH",
          scheduledAt: new Date(NOW.getTime() + 60000).toISOString(),
        },
      ]),
      persistence,
    ).run(from, to);
    await new EconomicCalendarIngestion(new FakeEconomicCalendarProvider([]), persistence).run(
      from,
      to,
    );
    expect((await database.client.query("SELECT status FROM economic_events", [])).rows).toEqual([
      { status: "CANCELLED" },
    ]);
    expect(
      (await database.client.query("SELECT * FROM economic_event_revisions", [])).rows,
    ).toHaveLength(2);
  });
  it("restores authority after a provider outage and restart", async () => {
    const from = new Date(NOW.getTime() - 86400000),
      to = new Date(NOW.getTime() + 7 * 86400000);
    await expect(
      new EconomicCalendarIngestion(
        {
          name: "FOREX_FACTORY",
          fetchWindow: () => Promise.reject(new Error("NETWORK_UNAVAILABLE")),
        },
        new PostgresEconomicCalendarPersistence(database.client),
      ).run(from, to),
    ).rejects.toThrow("NETWORK_UNAVAILABLE");
    expect(
      (await database.client.query("SELECT verified,last_verified_at FROM calendar_authority", []))
        .rows[0],
    ).toEqual({ verified: false, last_verified_at: null });
    await new EconomicCalendarIngestion(
      new FakeEconomicCalendarProvider([]),
      new PostgresEconomicCalendarPersistence(database.client),
    ).run(from, to);
    expect(
      (await database.client.query("SELECT verified,last_verified_at FROM calendar_authority", []))
        .rows[0],
    ).toEqual({ verified: true, last_verified_at: NOW });
  });

  it("rolls back current publication and supersession when replacement revision persistence fails", async () => {
    const from = new Date(NOW.getTime() - 86400000),
      to = new Date(NOW.getTime() + 7 * 86400000);
    const initial = {
      providerEventId: "atomic-speech",
      title: "Atomic speech",
      currency: "JPY",
      impact: "HIGH",
      scheduledAt: new Date(NOW.getTime() + 60000).toISOString(),
    };
    const publish = (scheduledAt: string) =>
      new EconomicCalendarIngestion(
        new FakeEconomicCalendarProvider([{ ...initial, scheduledAt }]),
        new PostgresEconomicCalendarPersistence(database.client),
      ).run(from, to);
    await publish(initial.scheduledAt);
    const capture = async () => ({
      events: (
        await database.client.query(
          "SELECT to_jsonb(e) AS evidence FROM economic_events e ORDER BY id",
          [],
        )
      ).rows,
      revisions: (
        await database.client.query(
          "SELECT to_jsonb(r) AS evidence FROM economic_event_revisions r ORDER BY id",
          [],
        )
      ).rows,
    });
    const before = await capture();
    await database.client.query(
      "CREATE FUNCTION public.rc1_reject_revision() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'RC1_SYNTHETIC_REVISION_WRITE_FAILURE'; END $$",
      [],
    );
    await database.client.query(
      "CREATE TRIGGER rc1_reject_revision BEFORE INSERT ON economic_event_revisions FOR EACH ROW EXECUTE FUNCTION public.rc1_reject_revision()",
      [],
    );
    try {
      await expect(publish(new Date(NOW.getTime() + 3600000).toISOString())).rejects.toThrow(
        "RC1_SYNTHETIC_REVISION_WRITE_FAILURE",
      );
      expect(await capture()).toEqual(before);
      expect(
        (
          await database.client.query(
            "SELECT verified,last_verified_at FROM calendar_authority",
            [],
          )
        ).rows,
      ).toEqual([{ verified: false, last_verified_at: NOW }]);
      expect(
        (
          await database.client.query(
            "SELECT verified FROM calendar_sync_runs ORDER BY verified DESC",
            [],
          )
        ).rows,
      ).toEqual([{ verified: true }, { verified: false }]);
    } finally {
      await database.client.query(
        "DROP TRIGGER rc1_reject_revision ON economic_event_revisions",
        [],
      );
      await database.client.query("DROP FUNCTION public.rc1_reject_revision()", []);
    }
  });
});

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
