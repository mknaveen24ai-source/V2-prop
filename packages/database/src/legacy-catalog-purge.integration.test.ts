import { randomUUID } from "node:crypto";
import { copyFile, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { createDatabaseClient } from "./client/index.js";
import { applyMigrations } from "./migrations/migrate.js";
import {
  authorizeDestructiveTestDatabase,
  insertChallengeCheckoutFixture,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";

// Identifier policy (Prop Venturas rebrand): migration 0057 renames the surviving model to
// PROP_VENTURAS_ONE_STEP. Everything this suite does before 0057 runs (databases at 0044, 0046 and
// 0056) operates on what the applied migrations created, so the legacy `PIPZORA_*` codes, the
// `md5('pipzora:...')` primary keys and the re-executed 0045 purge text stay as authored: the purge
// is a byte-identical applied migration whose own validation names those identifiers.
const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
const catalogTables = [
  "challenge_models",
  "challenge_products",
  "challenge_model_rule_versions",
  "challenge_model_phase_rules",
] as const;
let beforePurgeFolder: string;
let beforeUnlimitedFolder: string;
let beforeRenameFolder: string;
let emptyMigrationsFolder: string;
let purgeSql: string;
const retainedDatabases: string[] = [];

async function database(beforePurge: boolean | string = true): Promise<IsolatedTestDatabase> {
  const result = await createIsolatedTestDatabase({
    authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
    migrationsFolder:
      typeof beforePurge === "string"
        ? beforePurge
        : beforePurge
          ? beforePurgeFolder
          : migrationsFolder,
  });
  retainedDatabases.push(result.databaseName);
  return result;
}

async function inventory(db: IsolatedTestDatabase) {
  const names = await db.client.query<{ tablename: string }>(
    "SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname='public' ORDER BY tablename",
    [],
  );
  const counts: Record<string, number> = {};
  for (const { tablename } of names.rows) {
    if (!/^[a-z_]+$/.test(tablename)) throw new Error("Unexpected public table identifier");
    const result = await db.client.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM public."${tablename}"`,
      [],
    );
    counts[tablename] = Number(result.rows[0]!.count);
  }
  const catalog: Record<string, unknown[]> = {};
  for (const table of catalogTables) {
    const result = await db.client.query<{ row: { id: string } }>(
      `SELECT to_jsonb(t) AS row FROM public.${table} t ORDER BY id`,
      [],
    );
    catalog[table] = result.rows.map(({ row }) => row);
  }
  return { database: db.databaseName, counts, catalog };
}

async function evidence(name: string, value: unknown) {
  const directory = process.env["LEGACY_PURGE_EVIDENCE_DIR"];
  if (directory) await writeFile(join(directory, name), JSON.stringify(value, null, 2) + "\n");
}

async function assertCurrentCatalog(
  db: IsolatedTestDatabase,
  modelCode: "PIPZORA_ONE_STEP" | "PROP_VENTURAS_ONE_STEP" = "PROP_VENTURAS_ONE_STEP",
) {
  expect(
    (await db.client.query("SELECT model_code,status FROM challenge_models", [])).rows,
  ).toEqual([{ model_code: modelCode, status: "ACTIVE" }]);
  expect(
    (
      await db.client.query(
        "SELECT account_size::text,base_price::text,billing_kind,status FROM challenge_products ORDER BY challenge_products.account_size",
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
}

beforeAll(async () => {
  vi.stubEnv("PROP_VENTURAS_RETAIN_ISOLATED_TEST_DATABASES", "true");
  beforePurgeFolder = await mkdtemp(join(tmpdir(), "legacy-purge-002-migrations-"));
  await mkdir(join(beforePurgeFolder, "meta"));
  emptyMigrationsFolder = await mkdtemp(join(tmpdir(), "legacy-purge-002-empty-"));
  await mkdir(join(emptyMigrationsFolder, "meta"));
  await writeFile(
    join(emptyMigrationsFolder, "meta/_journal.json"),
    JSON.stringify({ entries: [] }),
  );
  const journal = JSON.parse(
    await readFile(join(migrationsFolder, "meta/_journal.json"), "utf8"),
  ) as {
    entries: { idx: number; tag: string }[];
  };
  // Prove 0045/0046 preservation at their historical checkpoint before 0047's prospective switch.
  beforeUnlimitedFolder = await mkdtemp(join(tmpdir(), "legacy-purge-pre47-"));
  await mkdir(join(beforeUnlimitedFolder, "meta"));
  const beforeUnlimited = { ...journal, entries: journal.entries.filter(({ idx }) => idx < 47) };
  await Promise.all(
    beforeUnlimited.entries.map(({ tag }) =>
      copyFile(join(migrationsFolder, `${tag}.sql`), join(beforeUnlimitedFolder, `${tag}.sql`)),
    ),
  );
  await writeFile(
    join(beforeUnlimitedFolder, "meta/_journal.json"),
    JSON.stringify(beforeUnlimited),
  );
  // The last checkpoint before the brand rename: the 0045 purge text can still be re-validated here.
  beforeRenameFolder = await mkdtemp(join(tmpdir(), "legacy-purge-pre57-"));
  await mkdir(join(beforeRenameFolder, "meta"));
  const beforeRename = { ...journal, entries: journal.entries.filter(({ idx }) => idx < 57) };
  await Promise.all(
    beforeRename.entries.map(({ tag }) =>
      copyFile(join(migrationsFolder, `${tag}.sql`), join(beforeRenameFolder, `${tag}.sql`)),
    ),
  );
  await writeFile(join(beforeRenameFolder, "meta/_journal.json"), JSON.stringify(beforeRename));
  journal.entries = journal.entries.filter(({ idx }) => idx < 45);
  await Promise.all(
    journal.entries.map(({ tag }) =>
      copyFile(join(migrationsFolder, `${tag}.sql`), join(beforePurgeFolder, `${tag}.sql`)),
    ),
  );
  await writeFile(join(beforePurgeFolder, "meta/_journal.json"), JSON.stringify(journal));
  purgeSql = await readFile(join(migrationsFolder, "0045_legacy_catalog_purge.sql"), "utf8");
});
afterAll(async () => {
  await evidence("retained-databases.json", retainedDatabases);
  await rm(beforePurgeFolder, { recursive: true, force: true });
  await rm(beforeUnlimitedFolder, { recursive: true, force: true });
  await rm(beforeRenameFolder, { recursive: true, force: true });
  await rm(emptyMigrationsFolder, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

describe("exact unreferenced legacy seed catalog purge", () => {
  it("fresh initialization leaves exactly one model and the five approved weekly products", async () => {
    const db = await database(false);
    try {
      await assertCurrentCatalog(db);
      const state = await inventory(db);
      expect(Object.keys(state.counts)).toHaveLength(154);
      for (const table of [
        "users",
        "challenges",
        "trading_accounts",
        "payments",
        "weekly_subscriptions",
      ]) {
        expect(state.counts[table]).toBe(0);
      }
      await evidence("fresh-database-inventory.json", state);
    } finally {
      await db.close();
    }
  });

  it("upgrades exact 24-model/54-SKU seeds and preserves weekly identities and protected evidence", async () => {
    const db = await database();
    try {
      const user = randomUUID(),
        checkout = randomUUID(),
        account = randomUUID();
      const product = (
        await db.client.query<{ id: string }>(
          "SELECT id FROM challenge_products WHERE billing_kind='WEEKLY' AND account_size=10000",
          [],
        )
      ).rows[0]!.id;
      await db.client.query(
        "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,987654,$2,$2,'ACTIVE',now(),now())",
        [user, `${user}@legacy-purge.test`],
      );
      await insertChallengeCheckoutFixture(db, {
        checkoutId: checkout,
        userId: user,
        challengeProductId: product,
        productSnapshot: {
          modelCode: "PIPZORA_ONE_STEP",
          productId: product,
          billingKind: "WEEKLY",
        },
        unitBaseAmount: "9",
        unitFinalAmount: "9",
        status: "AWAITING_PAYMENT",
        createdAt: new Date(),
      });
      await db.client.query(
        "INSERT INTO weekly_subscriptions(id,user_id,initial_checkout_id,account_size,weekly_fee,unlock_fee,renewal_anchor,billing_state,created_at,updated_at) VALUES($1,$2,$3,10000,9,27,'2026-10-19T00:00:00Z','PENDING',now(),now())",
        [randomUUID(), user, checkout],
      );
      await db.client.query(
        "INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at) VALUES($1::uuid,$2,$1::text,'CHALLENGE','USD',10000,10000,10000,0,0,'PENDING',$3,1,now(),now())",
        [
          account,
          user,
          JSON.stringify({
            modelCode: "PIPZORA_ONE_STEP",
            productId: product,
            billingKind: "WEEKLY",
          }),
        ],
      );
      const before = await inventory(db);
      const otherCounters = (
        await db.client.query(
          "SELECT * FROM display_id_counters WHERE namespace<>'USER' ORDER BY namespace",
          [],
        )
      ).rows;
      expect(before.counts["challenge_models"]).toBe(25);
      expect(before.counts["challenge_products"]).toBe(59);
      const protectedRows = async () =>
        (
          await db.client.query(
            "SELECT jsonb_build_object('users',(SELECT jsonb_agg(to_jsonb(t)) FROM users t),'subscriptions',(SELECT jsonb_agg(to_jsonb(t)) FROM weekly_subscriptions t),'accounts',(SELECT jsonb_agg(to_jsonb(t)) FROM trading_accounts t),'mutations',(SELECT jsonb_agg(to_jsonb(t)) FROM balance_mutations t)) AS row",
            [],
          )
        ).rows;
      const preserved = await protectedRows();
      await applyMigrations({ database: db.client.db, migrationsFolder: beforeUnlimitedFolder });
      await applyMigrations({ database: db.client.db, migrationsFolder: beforeUnlimitedFolder });
      await assertCurrentCatalog(db, "PIPZORA_ONE_STEP");
      expect(await protectedRows()).toEqual(preserved);
      await expect(
        db.client.query("DELETE FROM balance_mutations WHERE trading_account_id=$1", [account]),
      ).rejects.toThrow();
      await expect(
        db.client.query("DELETE FROM weekly_subscriptions WHERE user_id=$1", [user]),
      ).rejects.toThrow("SUBSCRIPTION_SNAPSHOT_IMMUTABLE");
      const after = await inventory(db);
      const deleted: Record<string, unknown[]> = {};
      for (const table of catalogTables) {
        const survivingIds = new Set(
          (after.catalog[table] as { id: string }[]).map(({ id }) => id),
        );
        deleted[table] = (before.catalog[table] as { id: string }[]).filter(
          ({ id }) => !survivingIds.has(id),
        );
        expect(after.catalog[table]).toEqual(
          (before.catalog[table] as { id: string }[]).filter(({ id }) => survivingIds.has(id)),
        );
      }
      expect(deleted["challenge_models"]).toHaveLength(24);
      expect(deleted["challenge_products"]).toHaveLength(54);
      expect(deleted["challenge_model_rule_versions"]).toHaveLength(24);
      expect(deleted["challenge_model_phase_rules"]).toHaveLength(48);
      // The full chain now also bootstraps USER above this preserved fixture's ID.
      expect(
        (
          await db.client.query(
            "SELECT next_value FROM display_id_counters WHERE namespace='USER'",
            [],
          )
        ).rows,
      ).toEqual([{ next_value: "987655" }]);
      expect(
        (
          await db.client.query(
            "SELECT * FROM display_id_counters WHERE namespace<>'USER' ORDER BY namespace",
            [],
          )
        ).rows,
      ).toEqual(otherCounters);
      for (const table of Object.keys(before.counts).filter(
        (name) => !catalogTables.includes(name as (typeof catalogTables)[number]),
      )) {
        expect(after.counts[table], table).toEqual(
          before.counts[table]! + (table === "display_id_counters" ? 1 : 0),
        );
      }
      expect(
        (await db.client.query("SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations", []))
          .rows,
      ).toEqual([{ n: 47 }]);
      await applyMigrations({ database: db.client.db, migrationsFolder });
      const prospective = await inventory(db);
      const active = (
        await db.client.query<{ id: string; effective_at: Date }>(
          "SELECT id,effective_at FROM challenge_model_rule_versions WHERE status='ACTIVE' AND rule_version=3 AND duration_days IS NULL",
          [],
        )
      ).rows;
      expect(active).toHaveLength(1);
      const rule = active[0]!;
      const updatedAt = (
        await db.client.query<{ at: string }>(
          "SELECT to_jsonb(effective_at) #>> '{}' AS at FROM challenge_model_rule_versions WHERE id=$1",
          [rule.id],
        )
      ).rows[0]!.at;
      expect(prospective.catalog["challenge_products"]).toEqual(
        (after.catalog["challenge_products"] as Record<string, unknown>[]).map((row) => ({
          ...row,
          model_rule_version_id: rule.id,
          product_version: 3,
          updated_at: updatedAt,
        })),
      );
      const previous = (
        after.catalog["challenge_model_rule_versions"] as Record<string, unknown>[]
      ).find((row) => row["rule_version"] === 2)!;
      expect(previous["duration_days"]).toBe(30);
      expect(prospective.catalog["challenge_model_rule_versions"]).toContainEqual({
        ...previous,
        status: "SUPERSEDED",
      });
      expect(prospective.counts["challenge_models"]).toBe(1);
      expect(prospective.counts["challenge_products"]).toBe(5);
      expect(Object.keys(prospective.counts)).toHaveLength(154);
      expect(
        (await db.client.query("SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations", []))
          .rows,
      ).toEqual([{ n: 58 }]);
      // 0057 renamed the surviving model; the purchased "PIPZORA_ONE_STEP" snapshots on the
      // preserved checkout and account are historical evidence and stay byte-identical.
      await assertCurrentCatalog(db);
      expect(await protectedRows()).toEqual(preserved);
      await evidence("populated-upgrade-inventory.json", {
        prospective,
        before,
        after,
        deleted,
        preservedUser: user,
        preservedAccount: account,
      });
    } finally {
      await db.close();
    }
  });

  it.each([undefined, "local", "test", "staging", "production"])(
    "initializes the full migration sequence with environment=%s and no destructive flags",
    async (environment) => {
      // The factory positively verifies and creates this disposable test database.
      // Only the synthetic connection context changes; no staging/production host is used.
      const db = await database(emptyMigrationsFolder);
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
              "SELECT current_setting('prop_venturas.allow_destructive_development',true) AS authorization,current_setting('prop_venturas.legacy_purge_database',true) AS target",
              [],
            )
          ).rows,
        ).toEqual([{ authorization: null, target: null }]);
        await applyMigrations({ database: migrationClient.db, migrationsFolder });
        await assertCurrentCatalog(db);
        await evidence(`fresh-${environment ?? "unset"}-inventory.json`, await inventory(db));
      } finally {
        await migrationClient.close();
        await db.close();
      }
    },
  );

  it.each([
    "DELETE FROM challenge_products WHERE id=md5('pipzora:sku:PIPZORA_PULSE:5000.00000000')::uuid",
    "DELETE FROM challenge_model_phase_rules WHERE id=md5('pipzora:phase:PIPZORA_PULSE:1')::uuid",
    `DELETE FROM challenge_products WHERE model_id=md5('pipzora:model:PIPZORA_PULSE')::uuid;
     DELETE FROM challenge_model_phase_rules WHERE rule_version_id=md5('pipzora:rule:PIPZORA_PULSE:1')::uuid;
     DELETE FROM challenge_model_rule_versions WHERE id=md5('pipzora:rule:PIPZORA_PULSE:1')::uuid;
     DELETE FROM challenge_models WHERE id=md5('pipzora:model:PIPZORA_PULSE')::uuid`,
  ])("rejects a partial historical manifest without further deletion: %s", async (mutation) => {
    const db = await database();
    try {
      await db.client.query(mutation, []);
      const before = await inventory(db);
      await expect(db.client.query(purgeSql, [])).rejects.toThrow(
        "LEGACY_PURGE_PARTIAL_CATALOG_STATE",
      );
      expect(await inventory(db)).toEqual(before);
    } finally {
      await db.close();
    }
  });

  it.each([
    "UPDATE challenge_models SET status='ACTIVE' WHERE model_code='PIPZORA_PULSE'",
    "UPDATE challenge_products SET status='ACTIVE' WHERE id=md5('pipzora:sku:PIPZORA_PULSE:5000.00000000')::uuid",
    "UPDATE challenge_model_rule_versions SET status='SUPERSEDED' WHERE id=md5('pipzora:rule:PIPZORA_PULSE:1')::uuid",
    "UPDATE challenge_model_phase_rules SET phase_number=2 WHERE id=md5('pipzora:phase:PIPZORA_PULSE:1')::uuid",
    "UPDATE challenge_products SET model_rule_version_id=md5('pipzora:rule:PIPZORA_ONE_STEP:2')::uuid WHERE id=md5('pipzora:sku:PIPZORA_PULSE:5000.00000000')::uuid",
  ])("rejects an altered retired identity or status atomically: %s", async (mutation) => {
    const db = await database();
    try {
      await db.client.query(mutation, []);
      const before = await inventory(db);
      await expect(db.client.query(purgeSql, [])).rejects.toThrow(
        "LEGACY_PURGE_UNREVIEWED_CATALOG_IDENTITY",
      );
      expect(await inventory(db)).toEqual(before);
    } finally {
      await db.close();
    }
  });

  it("validates an already-clean catalog fully, including current rules and dependencies", async () => {
    // The 0045 purge text names the pre-rename model code, so it is re-validated at the 0056
    // checkpoint; after 0057 the same text would (correctly) reject the renamed catalog.
    const db = await database(beforeRenameFolder);
    try {
      const clean = await inventory(db);
      await db.client.query(purgeSql, []);
      expect(await inventory(db)).toEqual(clean);
      await db.client.query(
        "UPDATE challenge_products SET base_price=10 WHERE account_size=10000",
        [],
      );
      const invalidPrice = await inventory(db);
      await expect(db.client.query(purgeSql, [])).rejects.toThrow(
        "LEGACY_PURGE_CURRENT_CATALOG_INVARIANT_FAILED",
      );
      expect(await inventory(db)).toEqual(invalidPrice);
      await db.client.query(
        "UPDATE challenge_products SET base_price=9 WHERE account_size=10000",
        [],
      );
      await db.client.query(
        "UPDATE challenge_model_rule_versions SET consistency_percent=40 WHERE status='ACTIVE'",
        [],
      );
      const invalidRule = await inventory(db);
      await expect(db.client.query(purgeSql, [])).rejects.toThrow(
        "LEGACY_PURGE_CURRENT_CATALOG_INVARIANT_FAILED",
      );
      expect(await inventory(db)).toEqual(invalidRule);
      await db.client.query(
        "UPDATE challenge_model_rule_versions SET consistency_percent=35 WHERE status='ACTIVE'",
        [],
      );
      await db.client.query(
        "INSERT INTO outbox_messages(id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at) VALUES($1,'TestLegacyReference','Test',$1,'{\"modelCode\":\"PIPZORA_PULSE\"}',now(),now())",
        [randomUUID()],
      );
      const referenced = await inventory(db);
      await expect(db.client.query(purgeSql, [])).rejects.toThrow(
        "LEGACY_PURGE_DEPENDENCY_PRESENT",
      );
      expect(await inventory(db)).toEqual(referenced);
    } finally {
      await db.close();
    }
  });

  it("rolls back all seed deletions when the surviving weekly catalog is invalid", async () => {
    const db = await database();
    try {
      await db.client.query(
        "UPDATE challenge_products SET base_price=10 WHERE billing_kind='WEEKLY' AND account_size=10000",
        [],
      );
      const before = await inventory(db);
      await expect(db.client.query(purgeSql, [])).rejects.toThrow(
        "LEGACY_PURGE_CURRENT_CATALOG_INVARIANT_FAILED",
      );
      expect(await inventory(db)).toEqual(before);
    } finally {
      await db.close();
    }
  });

  it.each([
    {
      kind: "UUID",
      setup: "",
      columns:
        "product_id uuid NOT NULL REFERENCES public.challenge_products(id) ON DELETE CASCADE",
      value: "md5('pipzora:sku:PIPZORA_PULSE:5000.00000000')::uuid",
    },
    {
      kind: "numeric unique key",
      setup: "",
      columns:
        "model_number integer NOT NULL REFERENCES public.challenge_models(model_number) ON DELETE CASCADE",
      value: "1",
    },
    {
      kind: "composite unique key",
      setup:
        "ALTER TABLE public.challenge_models ADD CONSTRAINT synthetic_model_key UNIQUE(model_number,status);",
      columns:
        "model_number integer NOT NULL,model_status text NOT NULL,FOREIGN KEY(model_number,model_status) REFERENCES public.challenge_models(model_number,status) ON DELETE CASCADE",
      value: "1,'RETIRED'",
    },
  ])(
    "rejects an external cascading FK using $kind without deleting its evidence",
    async ({ setup, columns, value }) => {
      const db = await database();
      try {
        await db.client.query(
          `CREATE SCHEMA synthetic_dependency;
         ${setup}
         CREATE TABLE synthetic_dependency.records(id uuid PRIMARY KEY,${columns});
         INSERT INTO synthetic_dependency.records VALUES('${randomUUID()}',${value})`,
          [],
        );
        const before = await inventory(db);
        const dependency = (await db.client.query("SELECT * FROM synthetic_dependency.records", []))
          .rows;
        await expect(db.client.query(purgeSql, [])).rejects.toThrow(
          "LEGACY_PURGE_DEPENDENCY_PRESENT: synthetic_dependency.records",
        );
        expect(await inventory(db)).toEqual(before);
        expect(
          (await db.client.query("SELECT * FROM synthetic_dependency.records", [])).rows,
        ).toEqual(dependency);
      } finally {
        await db.close();
      }
    },
  );

  it("rolls back when a real FK checkout references an obsolete product", async () => {
    const db = await database();
    try {
      const user = randomUUID();
      const product = (
        await db.client.query<{ id: string }>(
          "SELECT id FROM challenge_products WHERE billing_kind='ONE_TIME' ORDER BY id LIMIT 1",
          [],
        )
      ).rows[0]!.id;
      await db.client.query(
        "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,987655,$2,$2,'ACTIVE',now(),now())",
        [user, `${user}@legacy-purge.test`],
      );
      await insertChallengeCheckoutFixture(db, {
        userId: user,
        challengeProductId: product,
        productSnapshot: { productId: product },
        unitBaseAmount: "10",
        unitFinalAmount: "10",
        createdAt: new Date(),
      });
      const before = await inventory(db);
      await expect(applyMigrations({ database: db.client.db, migrationsFolder })).rejects.toThrow();
      expect(await inventory(db)).toEqual(before);
      await evidence("blocked-fk-upgrade-inventory.json", before);
    } finally {
      await db.close();
    }
  });

  it("rolls back on a semantic outbox reference without an FK", async () => {
    const db = await database();
    try {
      await db.client.query(
        "INSERT INTO outbox_messages(id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at) VALUES($1,'TestLegacyReference','Test',$1,'{\"modelCode\":\"PIPZORA_PULSE\"}',now(),now())",
        [randomUUID()],
      );
      const before = await inventory(db);
      await expect(applyMigrations({ database: db.client.db, migrationsFolder })).rejects.toThrow();
      expect(await inventory(db)).toEqual(before);
      await evidence("blocked-semantic-upgrade-inventory.json", before);
    } finally {
      await db.close();
    }
  });
});
