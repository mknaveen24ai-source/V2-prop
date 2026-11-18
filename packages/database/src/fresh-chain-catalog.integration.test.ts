import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabaseClient } from "./client/index.js";
import { applyMigrations } from "./migrations/migrate.js";
import { allocateDisplayNumber } from "./operations/allocate-display-number.js";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";
import { withTransaction } from "./transactions/index.js";

const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));

/** The catalog, display counters and table inventory a freshly initialised database starts with. */
async function assertCurrentCatalog(db: IsolatedTestDatabase) {
  expect(
    (
      await db.client.query(
        "SELECT model_code,model_name,status FROM challenge_models ORDER BY model_number",
        [],
      )
    ).rows,
  ).toEqual([
    {
      model_code: "PROP_VENTURAS_ONE_STEP",
      model_name: "Prop Venturas One-Step",
      status: "ACTIVE",
    },
    {
      model_code: "PROP_VENTURAS_TWO_STEP",
      model_name: "Prop Venturas Two-Step",
      status: "INACTIVE",
    },
  ]);
  expect(
    (
      await db.client.query(
        "SELECT account_size::text,base_price::text,billing_kind,status FROM challenge_products WHERE challenge_type='ONE_STEP' ORDER BY challenge_products.account_size",
        [],
      )
    ).rows,
  ).toEqual(
    [
      [10000, 9],
      [25000, 19],
      [50000, 29],
      [100000, 49],
      [200000, 99],
    ].map(([size, fee]) => ({
      account_size: `${size}.00000000`,
      base_price: `${fee}.00000000`,
      billing_kind: "WEEKLY",
      status: "ACTIVE",
    })),
  );
  expect(
    (
      await db.client.query(
        "SELECT account_size::text,base_price::text,billing_kind,status FROM challenge_products WHERE challenge_type='TWO_STEP' ORDER BY challenge_products.account_size",
        [],
      )
    ).rows,
  ).toEqual(
    [
      ["10000.00000000", "11.99000000"],
      ["25000.00000000", "23.99000000"],
      ["50000.00000000", "39.99000000"],
      ["100000.00000000", "55.99000000"],
      ["200000.00000000", "95.99000000"],
    ].map(([account_size, base_price]) => ({
      account_size,
      base_price,
      billing_kind: "WEEKLY",
      status: "INACTIVE",
    })),
  );
}

describe("freshly initialised database", () => {
  let db: IsolatedTestDatabase;

  beforeAll(async () => {
    db = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
  }, 30_000);

  afterAll(async () => {
    if (db) {
      await db.close();
      await db.destroy();
    }
  });

  it("holds the active One-Step and inert Two-Step models and their five approved products each, with no sold or trading records", async () => {
    await assertCurrentCatalog(db);
    const tables = await db.client.query<{ tablename: string }>(
      "SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname='public' ORDER BY tablename",
      [],
    );
    expect(tables.rows).toHaveLength(180);
    for (const table of [
      "users",
      "challenges",
      "trading_accounts",
      "payments",
      "weekly_subscriptions",
    ]) {
      expect(
        (await db.client.query(`SELECT count(*)::int AS n FROM public.${table}`, [])).rows,
        table,
      ).toEqual([{ n: 0 }]);
    }
  });

  it("sells only the unlimited version-4 rule at the approved risk limits", async () => {
    expect(
      (
        await db.client.query(
          `SELECT v.rule_version,v.duration_days,count(*)::int AS products
             FROM challenge_products p JOIN challenge_model_rule_versions v ON v.id=p.model_rule_version_id
            WHERE p.status='ACTIVE' AND p.billing_kind='WEEKLY' AND v.status='ACTIVE'
            GROUP BY v.rule_version,v.duration_days`,
          [],
        )
      ).rows,
    ).toEqual([{ rule_version: 4, duration_days: null, products: 5 }]);
    expect(
      (
        await db.client.query(
          `SELECT v.daily_loss_percent::text AS daily,v.overall_loss_percent::text AS overall,
                  v.consistency_percent::text AS consistency,p.phase_number,p.profit_target_percent::text AS target
             FROM challenge_model_rule_versions v
             JOIN challenge_model_phase_rules p ON p.rule_version_id=v.id
            WHERE v.status='ACTIVE'`,
          [],
        )
      ).rows,
    ).toEqual([
      {
        daily: "2.00000000",
        overall: "4.00000000",
        consistency: "35.00000000",
        phase_number: 1,
        target: "12.00000000",
      },
    ]);
    expect(
      (
        await db.client.query(
          "SELECT duration_days FROM challenge_model_rule_versions WHERE rule_version=2",
          [],
        )
      ).rows,
    ).toEqual([{ duration_days: 30 }]);
  });

  it("bootstraps the display counters at 1 and replaying the runner preserves allocation", async () => {
    const counters = async () =>
      Object.fromEntries(
        (
          await db.client.query<{ namespace: string; next_value: string }>(
            "SELECT namespace,next_value FROM display_id_counters WHERE namespace IN ('USER','CHALLENGE_1S','FUNDED') ORDER BY namespace",
            [],
          )
        ).rows.map((row) => [row.namespace, row.next_value]),
      );
    expect(await counters()).toEqual({ CHALLENGE_1S: "1", FUNDED: "1", USER: "1" });
    expect(await withTransaction(db.client.pool, (tx) => allocateDisplayNumber(tx, "USER"))).toBe(
      1n,
    );
    const before = await counters();
    await applyMigrations({ database: db.client.db, migrationsFolder });
    expect(await counters()).toEqual(before);
    expect(
      (await db.client.query("SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations", []))
        .rows,
    ).toEqual([{ n: 71 }]);
  });
});

// The migrations carry no environment-specific destructive branch: initialising under any
// deployment context, with no flags set, yields the same catalog.
describe("initialisation does not depend on the connection's environment settings", () => {
  let emptyMigrationsFolder: string;

  beforeAll(async () => {
    emptyMigrationsFolder = await mkdtemp(join(tmpdir(), "fresh-chain-empty-"));
    await mkdir(join(emptyMigrationsFolder, "meta"));
    await writeFile(
      join(emptyMigrationsFolder, "meta/_journal.json"),
      JSON.stringify({ entries: [] }),
    );
  });

  afterAll(async () => {
    await rm(emptyMigrationsFolder, { recursive: true, force: true });
  });

  it.each([undefined, "local", "test", "staging", "production"])(
    "applies the full sequence with environment=%s",
    async (environment) => {
      // The factory creates and verifies the disposable database without applying anything.
      const db = await createIsolatedTestDatabase({
        authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
        migrationsFolder: emptyMigrationsFolder,
      });
      const isolatedUrl = new URL(loadDatabaseToolingConfig().databaseUrl);
      isolatedUrl.pathname = `/${db.databaseName}`;
      isolatedUrl.searchParams.delete("options");
      if (environment)
        isolatedUrl.searchParams.set("options", `-c prop_venturas.environment=${environment}`);
      const migrationClient = createDatabaseClient({ databaseUrl: isolatedUrl.toString() });
      try {
        expect(
          (
            await migrationClient.query(
              "SELECT current_setting('prop_venturas.allow_destructive_development',true) AS authorization",
              [],
            )
          ).rows,
        ).toEqual([{ authorization: null }]);
        await applyMigrations({ database: migrationClient.db, migrationsFolder });
        await assertCurrentCatalog(db);
      } finally {
        await migrationClient.close();
        await db.close();
        await db.destroy();
      }
    },
    // Each case builds a database and applies the whole chain; a loaded full-suite run needs more than the 5 s default.
    60_000,
  );
});
