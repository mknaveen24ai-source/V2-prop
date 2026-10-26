import { createHash, randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { applyMigrations } from "./migrations/migrate.js";
import {
  applyHistoricalRetentionMigrations,
  HISTORICAL_0030,
} from "./migrations/historical-retention.js";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  createHistoricalMigrationFolder,
  createHistoricalRetentionV1Folder,
  seedHistoricalCatalogFixture,
  protectedHistoricalEvidence,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";

// Identifier policy (Prop Venturas rebrand): every database here stops at originals 0000-0047,
// before migration 0057 renames the brand, so the retained `PIPZORA_*` model codes and the
// `md5('pipzora:...')` primary keys below are the data the applied migrations created. The
// `pipzora_migrations` ledger schema is the pre-0057 runtime name, kept only to prove a database
// created by the previous release still fails closed instead of reaching the standard runner.
const currentMigrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
// The reviewed v1 lineage covers originals 0000-0047; see createHistoricalRetentionV1Folder.
let migrationsFolder: string;
let prefixFolder: string;
const cleanups: string[] = [];

async function createFixture(folder = prefixFolder) {
  const database = await createIsolatedTestDatabase({
    authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
    migrationsFolder: folder,
  });
  try {
    const ids = await seedHistoricalCatalogFixture(database);
    return { database, ids };
  } catch (error) {
    await dispose(database);
    throw error;
  }
}
async function dispose(database: IsolatedTestDatabase) {
  await database.close();
  await database.destroy();
}
async function history(database: IsolatedTestDatabase) {
  return (await database.client.query("SELECT * FROM drizzle.__drizzle_migrations ORDER BY id", []))
    .rows;
}
async function catalog(database: IsolatedTestDatabase) {
  return (
    await database.client.query(
      `SELECT
    (SELECT count(*)::int FROM challenge_models WHERE status='RETIRED') AS retired_models,
    (SELECT count(*)::int FROM challenge_products WHERE status='RETIRED') AS retired_products,
    (SELECT count(*)::int FROM challenge_model_rule_versions v JOIN challenge_models m ON m.id=v.model_id WHERE m.status='RETIRED') AS retired_rules,
    (SELECT count(*)::int FROM challenge_model_phase_rules p JOIN challenge_model_rule_versions v ON v.id=p.rule_version_id JOIN challenge_models m ON m.id=v.model_id WHERE m.status='RETIRED') AS retired_phases,
    (SELECT count(*)::int FROM challenge_products WHERE status='ACTIVE' AND billing_kind='WEEKLY') AS active_weekly,
    (SELECT count(*)::int FROM challenge_model_rule_versions v JOIN challenge_models m ON m.id=v.model_id WHERE m.status='ACTIVE' AND v.status='ACTIVE' AND v.rule_version=3 AND v.duration_days IS NULL) AS saleable_v3`,
      [],
    )
  ).rows[0];
}
async function retiredCatalogEvidence(database: IsolatedTestDatabase) {
  const result: Record<string, { count: number; sha256: string }> = {};
  const sources: Record<string, string> = {
    models: "challenge_models t WHERE t.status='RETIRED'",
    products: "challenge_products t WHERE t.status='RETIRED'",
    rules:
      "challenge_model_rule_versions t JOIN challenge_models m ON m.id=t.model_id WHERE m.status='RETIRED'",
    phases:
      "challenge_model_phase_rules t JOIN challenge_model_rule_versions v ON v.id=t.rule_version_id JOIN challenge_models m ON m.id=v.model_id WHERE m.status='RETIRED'",
  };
  for (const [name, source] of Object.entries(sources)) {
    const rows = (
      await database.client.query(`SELECT to_jsonb(t)::text AS row FROM ${source} ORDER BY row`, [])
    ).rows;
    result[name] = {
      count: rows.length,
      sha256: createHash("sha256").update(JSON.stringify(rows)).digest("hex"),
    };
  }
  return result;
}
async function noCompatibilityMarker(database: IsolatedTestDatabase) {
  expect(
    (
      await database.client.query(
        "SELECT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname IN ('prop_venturas_migrations','pipzora_migrations')) AS present",
        [],
      )
    ).rows,
  ).toEqual([{ present: false }]);
}

beforeAll(async () => {
  migrationsFolder = await createHistoricalRetentionV1Folder(currentMigrationsFolder);
  prefixFolder = await createHistoricalMigrationFolder(migrationsFolder);
}, 30_000);
afterAll(async () => {
  if (migrationsFolder) await rm(migrationsFolder, { recursive: true, force: true });
  if (prefixFolder) await rm(prefixFolder, { recursive: true, force: true });
  for (const folder of cleanups) await rm(folder, { recursive: true, force: true });
});

describe("historical-retention-v1 real PostgreSQL lineage", () => {
  it("preserves synthetic populated 0039 historical and financial rows and truthfully records all eight operations", async () => {
    const { database, ids } = await createFixture();
    try {
      const before = await protectedHistoricalEvidence(database);
      const retiredBefore = await retiredCatalogEvidence(database);
      const originalHistory = await history(database);
      expect(originalHistory).toHaveLength(40);
      // Require nonempty historical, financial and trading evidence for every protected table.
      for (const table of Object.keys(before))
        expect(before[table]!.count, table).toBeGreaterThan(0);
      expect(
        (
          await database.client.query(
            `SELECT
        c.quantity=1 AND c.total_final_amount=10 AND
        (SELECT count(*) FROM challenge_orders o WHERE o.checkout_id=c.id)=1 AND
        (SELECT sum(o.final_amount) FROM challenge_orders o WHERE o.checkout_id=c.id)=c.total_final_amount AND
        (SELECT i.source_amount FROM payment_provider_invoices i JOIN payments p ON p.id=i.payment_id WHERE p.challenge_checkout_id=c.id)=c.total_final_amount AND
        (SELECT bool_and(e.amount=c.total_final_amount) FROM ledger_entries e JOIN ledger_transactions l ON l.id=e.ledger_transaction_id JOIN payments p ON p.id=l.source_id WHERE p.challenge_checkout_id=c.id)
        AS reconciled FROM challenge_checkouts c WHERE c.id=$1`,
            [ids["checkout"]],
          )
        ).rows,
      ).toEqual([{ reconciled: true }]);
      await applyHistoricalRetentionMigrations({ database: database.client.db, migrationsFolder });
      expect(await protectedHistoricalEvidence(database)).toEqual(before);
      expect(await retiredCatalogEvidence(database)).toEqual(retiredBefore);
      expect(await history(database)).toEqual(originalHistory);
      const evidenceFolder = process.env["PROP_VENTURAS_LOCAL_CATALOG_EVIDENCE_DIR"];
      if (evidenceFolder) {
        await mkdir(evidenceFolder, { recursive: true });
        await writeFile(
          join(evidenceFolder, "synthetic-protected-row-equality.json"),
          JSON.stringify(
            {
              fixture: "synthetic populated0039; no private database reads",
              database: database.databaseName,
              comparison:
                "every original row and original column; additive schema columns excluded",
              before,
              retiredCatalogBefore: retiredBefore,
              retiredCatalogAfter: await retiredCatalogEvidence(database),
              after: await protectedHistoricalEvidence(database),
              equal: true,
              catalog: await catalog(database),
              originalMigrationRows: originalHistory.length,
              compatibilityOperations: (
                await database.client.query(
                  "SELECT original_idx,operation_kind,operation_hash FROM prop_venturas_migrations.compatibility_operations ORDER BY original_idx",
                  [],
                )
              ).rows,
            },
            null,
            2,
          ) + "\n",
        );
      }
      expect(await catalog(database)).toEqual({
        retired_models: 24,
        retired_products: 54,
        retired_rules: 24,
        retired_phases: 48,
        active_weekly: 5,
        saleable_v3: 1,
      });
      expect(
        (
          await database.client.query(
            "SELECT original_idx,operation_kind FROM prop_venturas_migrations.compatibility_operations ORDER BY original_idx",
            [],
          )
        ).rows,
      ).toEqual(
        Array.from({ length: 8 }, (_, idx) => ({
          original_idx: idx + 40,
          operation_kind: idx + 40 === 45 || idx + 40 === 47 ? "superseded" : "executed-original",
        })),
      );
      expect(
        (
          await database.client.query(
            "SELECT duration_days FROM challenge_model_rule_versions WHERE id=$1",
            [ids["canonicalRule"]],
          )
        ).rows,
      ).toEqual([{ duration_days: 30 }]);
      expect(
        (
          await database.client.query(
            "SELECT p.challenge_model_id AS model_id,p.model_rule_version_id,t.rule_snapshot_version,t.rule_snapshot->>'durationDays' AS duration FROM challenges p JOIN challenge_phases ph ON ph.challenge_id=p.id JOIN challenge_phase_attempts a ON a.challenge_phase_id=ph.id JOIN trading_accounts t ON t.id=a.trading_account_id WHERE t.id=$1",
            [ids["account"]],
          )
        ).rows,
      ).toEqual([
        {
          model_id: ids["canonicalModel"],
          model_rule_version_id: ids["canonicalRule"],
          rule_snapshot_version: 2,
          duration: "30",
        },
      ]);
      const upgraded = await protectedHistoricalEvidence(database);
      const ledger = (
        await database.client.query(
          "SELECT * FROM prop_venturas_migrations.compatibility_operations ORDER BY original_idx",
          [],
        )
      ).rows;
      await applyHistoricalRetentionMigrations({ database: database.client.db, migrationsFolder });
      await applyMigrations({ database: database.client.db, migrationsFolder });
      expect(await protectedHistoricalEvidence(database)).toEqual(upgraded);
      expect(
        (
          await database.client.query(
            "SELECT * FROM prop_venturas_migrations.compatibility_operations ORDER BY original_idx",
            [],
          )
        ).rows,
      ).toEqual(ledger);
      expect(await history(database)).toEqual(originalHistory);
    } finally {
      await dispose(database);
    }
  }, 30_000);

  it("accepts only the SHA256-authenticated historical0030 SQL byte variant after real execution", async () => {
    const folder = await createHistoricalMigrationFolder(migrationsFolder);
    cleanups.push(folder);
    const journal = JSON.parse(await readFile(join(folder, "meta/_journal.json"), "utf8")) as {
      entries: { idx: number; tag: string }[];
    };
    const tag = journal.entries.find(({ idx }) => idx === 30)!.tag;
    const canonical = await readFile(join(migrationsFolder, `${tag}.sql`));
    expect(canonical.byteLength).toBe(4758);
    expect(createHash("sha256").update(canonical).digest("hex")).toBe(
      "5cb3fb4f43bbb116cd13e6fcf286b5e1cceace12c8a8a293e81fdf5bfe7924e3",
    );
    expect(canonical.subarray(-2)).toEqual(Buffer.from(";\n"));
    // Git-proven revision 2c8f24a differs by exactly one trailing LF byte.
    // Authenticate both byte sequences without requiring historical Git objects.
    const contents = Buffer.concat([canonical, Buffer.from([0x0a])]);
    expect(contents.byteLength).toBe(4759);
    expect(contents.subarray(-3)).toEqual(Buffer.from(";\n\n"));
    expect(createHash("sha256").update(contents).digest("hex")).toBe(HISTORICAL_0030.sha256);
    await writeFile(join(folder, `${tag}.sql`), contents);
    const { database } = await createFixture(folder);
    try {
      const before = await history(database);
      expect(before[30]?.["hash"]).toBe(HISTORICAL_0030.sha256);
      await applyHistoricalRetentionMigrations({ database: database.client.db, migrationsFolder });
      expect(await history(database)).toEqual(before);
      const corruptedFolder = await mkdtemp(join(tmpdir(), "catalog-compat-manifest-"));
      cleanups.push(corruptedFolder);
      await cp(migrationsFolder, corruptedFolder, { recursive: true });
      for (const name of ["original-manifest.json", "operation-manifest.json"]) {
        const path = join(corruptedFolder, "compatibility/historical-retention-v1", name);
        const original = await readFile(path);
        await writeFile(path, Buffer.concat([original, Buffer.from([0x0a])]));
        await expect(
          applyHistoricalRetentionMigrations({
            database: database.client.db,
            migrationsFolder: corruptedFolder,
          }),
        ).rejects.toThrow(/manifest checksum changed/);
        expect(await history(database)).toEqual(before);
        await writeFile(path, original);
      }
    } finally {
      await dispose(database);
    }
    // Execute unrecognized whitespace variants too: neither may inherit the
    // single authenticated historical checksum exception.
    for (const suffix of [Buffer.from([0x0a]), Buffer.from([0x20])]) {
      const unknownFolder = await createHistoricalMigrationFolder(migrationsFolder);
      cleanups.push(unknownFolder);
      const unknown = Buffer.concat([contents, suffix]);
      await writeFile(join(unknownFolder, `${tag}.sql`), unknown);
      const { database: unknownDatabase } = await createFixture(unknownFolder);
      try {
        const before = await history(unknownDatabase);
        expect(before[30]?.["hash"]).toBe(createHash("sha256").update(unknown).digest("hex"));
        expect(before[30]?.["hash"]).not.toBe(HISTORICAL_0030.sha256);
        await expect(
          applyHistoricalRetentionMigrations({
            database: unknownDatabase.client.db,
            migrationsFolder,
          }),
        ).rejects.toThrow("starting history checksum mismatch at 30");
        expect(await history(unknownDatabase)).toEqual(before);
        await noCompatibilityMarker(unknownDatabase);
      } finally {
        await dispose(unknownDatabase);
      }
    }
  }, 30_000);

  it.each([40, 45, 47])(
    "rolls back SQL, catalog, protected rows and lineage after operation %i fails",
    async (operation) => {
      const { database } = await createFixture();
      try {
        const before = await protectedHistoricalEvidence(database),
          originalHistory = await history(database);
        await expect(
          applyHistoricalRetentionMigrations({
            database: database.client.db,
            migrationsFolder,
            afterOperation: async (idx) => {
              await Promise.resolve();
              if (idx === operation) throw new Error("SYNTHETIC_INJECTED_ROLLBACK");
            },
          }),
        ).rejects.toThrow("SYNTHETIC_INJECTED_ROLLBACK");
        expect(await protectedHistoricalEvidence(database)).toEqual(before);
        expect(await history(database)).toEqual(originalHistory);
        await noCompatibilityMarker(database);
        expect(
          (
            await database.client.query(
              "SELECT to_regclass('public.funded_risk_policy_adoptions') AS table_name",
              [],
            )
          ).rows,
        ).toEqual([{ table_name: null }]);
        await applyHistoricalRetentionMigrations({
          database: database.client.db,
          migrationsFolder,
        });
        expect(await protectedHistoricalEvidence(database)).toEqual(before);
      } finally {
        await dispose(database);
      }
    },
    30_000,
  );

  it("recovers after the upgrade backend is terminated inside its transaction", async () => {
    const { database } = await createFixture();
    try {
      const before = await protectedHistoricalEvidence(database);
      await expect(
        applyHistoricalRetentionMigrations({
          database: database.client.db,
          migrationsFolder,
          afterOperation: async (idx) => {
            if (idx !== 45) return;
            const targets = (
              await database.client.query<{ pid: number }>(
                "SELECT a.pid FROM pg_stat_activity a JOIN pg_locks l ON l.pid=a.pid WHERE a.datname=current_database() AND l.locktype='advisory' AND a.pid<>pg_backend_pid() AND l.granted",
                [],
              )
            ).rows;
            expect(targets).toHaveLength(1);
            expect(
              (
                await database.client.query("SELECT pg_terminate_backend($1) AS terminated", [
                  targets[0]!.pid,
                ])
              ).rows,
            ).toEqual([{ terminated: true }]);
          },
        }),
      ).rejects.toThrow();
      expect(await protectedHistoricalEvidence(database)).toEqual(before);
      await noCompatibilityMarker(database);
      await applyHistoricalRetentionMigrations({ database: database.client.db, migrationsFolder });
      expect(await protectedHistoricalEvidence(database)).toEqual(before);
    } finally {
      await dispose(database);
    }
  }, 30_000);

  it("serializes competing compatibility upgrades and records one operation set", async () => {
    const { database } = await createFixture();
    try {
      const before = await protectedHistoricalEvidence(database);
      await Promise.all(
        [1, 2, 3].map(() =>
          applyHistoricalRetentionMigrations({ database: database.client.db, migrationsFolder }),
        ),
      );
      expect(
        (
          await database.client.query(
            "SELECT count(*)::int AS n FROM prop_venturas_migrations.compatibility_operations",
            [],
          )
        ).rows,
      ).toEqual([{ n: 8 }]);
      expect(await protectedHistoricalEvidence(database)).toEqual(before);
      expect(await history(database)).toHaveLength(40);
    } finally {
      await dispose(database);
    }
  }, 30_000);

  it.each(["checksum", "timestamp", "extra", "missing"])(
    "rejects unknown %s starting history without business effects",
    async (kind) => {
      const { database } = await createFixture();
      try {
        if (kind === "checksum")
          await database.client.query(
            "UPDATE drizzle.__drizzle_migrations SET hash=repeat('f',64) WHERE id=(SELECT min(id) FROM drizzle.__drizzle_migrations)",
            [],
          );
        if (kind === "timestamp")
          await database.client.query(
            "UPDATE drizzle.__drizzle_migrations SET created_at=created_at+1 WHERE id=(SELECT min(id) FROM drizzle.__drizzle_migrations)",
            [],
          );
        if (kind === "extra")
          await database.client.query(
            "INSERT INTO drizzle.__drizzle_migrations(hash,created_at) VALUES(repeat('f',64),9999999999999)",
            [],
          );
        if (kind === "missing")
          await database.client.query(
            "DELETE FROM drizzle.__drizzle_migrations WHERE id=(SELECT max(id) FROM drizzle.__drizzle_migrations)",
            [],
          );
        const before = await protectedHistoricalEvidence(database);
        await expect(
          applyHistoricalRetentionMigrations({ database: database.client.db, migrationsFolder }),
        ).rejects.toThrow(/HISTORICAL_RETENTION_REJECTED/);
        expect(await protectedHistoricalEvidence(database)).toEqual(before);
        await noCompatibilityMarker(database);
      } finally {
        await dispose(database);
      }
    },
    30_000,
  );

  it("rejects corrupt compatibility accounting through both runners", async () => {
    const { database } = await createFixture();
    try {
      await applyHistoricalRetentionMigrations({ database: database.client.db, migrationsFolder });
      await database.client.query(
        "UPDATE prop_venturas_migrations.compatibility_operations SET operation_hash=repeat('0',64) WHERE original_idx=45",
        [],
      );
      const before = await protectedHistoricalEvidence(database);
      await expect(
        applyHistoricalRetentionMigrations({ database: database.client.db, migrationsFolder }),
      ).rejects.toThrow(/checksum|accounting/);
      await expect(
        applyMigrations({ database: database.client.db, migrationsFolder }),
      ).rejects.toThrow(/checksum|accounting/);
      expect(await protectedHistoricalEvidence(database)).toEqual(before);
      expect(await history(database)).toHaveLength(40);
    } finally {
      await dispose(database);
    }
  }, 30_000);

  it("rejects future migrations until a separately reviewed compatibility plan exists", async () => {
    const { database } = await createFixture();
    const folder = await mkdtemp(join(tmpdir(), "catalog-compat-future-"));
    cleanups.push(folder);
    try {
      await applyHistoricalRetentionMigrations({ database: database.client.db, migrationsFolder });
      await cp(migrationsFolder, folder, { recursive: true });
      const journal = JSON.parse(await readFile(join(folder, "meta/_journal.json"), "utf8")) as {
        entries: Record<string, unknown>[];
      };
      journal.entries.push({
        idx: 48,
        version: "7",
        when: 9999999999999,
        tag: "0048_synthetic_future",
        breakpoints: true,
      });
      await writeFile(join(folder, "meta/_journal.json"), JSON.stringify(journal));
      await writeFile(
        join(folder, "0048_synthetic_future.sql"),
        "CREATE TABLE synthetic_future_should_never_run(id integer);",
      );
      await expect(
        applyMigrations({ database: database.client.db, migrationsFolder: folder }),
      ).rejects.toThrow(/future migrations require/);
      expect(
        (
          await database.client.query(
            "SELECT to_regclass('synthetic_future_should_never_run') AS present",
            [],
          )
        ).rows,
      ).toEqual([{ present: null }]);
    } finally {
      await dispose(database);
    }
  }, 30_000);

  it("refuses migration 0048 on a compatibility lineage until a reviewed plan exists", async () => {
    const { database } = await createFixture();
    try {
      await applyHistoricalRetentionMigrations({ database: database.client.db, migrationsFolder });
      const before = await protectedHistoricalEvidence(database);
      await expect(
        applyHistoricalRetentionMigrations({
          database: database.client.db,
          migrationsFolder: currentMigrationsFolder,
        }),
      ).rejects.toThrow(/future migrations require an explicit compatibility plan/);
      await expect(
        applyMigrations({
          database: database.client.db,
          migrationsFolder: currentMigrationsFolder,
        }),
      ).rejects.toThrow(/future migrations require an explicit compatibility plan/);
      expect(
        (await database.client.query("SELECT to_regclass('account_risk_holds') AS present", []))
          .rows,
      ).toEqual([{ present: null }]);
      expect(await protectedHistoricalEvidence(database)).toEqual(before);
    } finally {
      await dispose(database);
    }
  }, 30_000);

  // The second name is the ledger schema's name before migration 0057: a database created by the
  // previous release must still be recognised as compatibility-managed (and fail closed here)
  // rather than be mistaken for "no lineage" and handed to the standard runner.
  it.each(["prop_venturas_migrations", "pipzora_migrations"])(
    "rejects a partial durable lineage marker (%s) instead of silently reentering standard migrations",
    async (ledgerSchema) => {
      const { database } = await createFixture();
      try {
        await database.client.query(`CREATE SCHEMA ${ledgerSchema}`, []);
        const before = await protectedHistoricalEvidence(database);
        await expect(
          applyMigrations({ database: database.client.db, migrationsFolder }),
        ).rejects.toThrow();
        expect(await protectedHistoricalEvidence(database)).toEqual(before);
        expect(await history(database)).toHaveLength(40);
      } finally {
        await dispose(database);
      }
    },
    30_000,
  );

  it("detects an injected historical-row rewrite and rolls back all upgrade operations", async () => {
    const { database } = await createFixture();
    try {
      const before = await protectedHistoricalEvidence(database);
      await expect(
        applyHistoricalRetentionMigrations({
          database: database.client.db,
          migrationsFolder,
          afterOperation: async (idx, transaction) => {
            if (idx === 47)
              await transaction.execute(
                sql`UPDATE risk_warnings SET evidence='{"syntheticInjectedRewrite":true}'::jsonb`,
              );
          },
        }),
      ).rejects.toThrow();
      expect(await protectedHistoricalEvidence(database)).toEqual(before);
      await noCompatibilityMarker(database);
    } finally {
      await dispose(database);
    }
  }, 30_000);

  it.each([
    [
      "retired price",
      "UPDATE challenge_products SET base_price=base_price+1 WHERE id=md5('pipzora:sku:PIPZORA_PULSE:5000.00000000')::uuid",
    ],
    [
      "retired rule",
      "UPDATE challenge_model_rule_versions SET daily_loss_percent=3 WHERE id=md5('pipzora:rule:PIPZORA_PULSE:1')::uuid",
    ],
    [
      "canonical rule",
      "UPDATE challenge_model_rule_versions SET daily_loss_percent=3 WHERE rule_version=3",
    ],
    [
      "canonical product",
      "UPDATE challenge_products SET base_price=10 WHERE status='ACTIVE' AND account_size=10000",
    ],
  ])(
    "rejects a corrupted completed %s catalog through both runners",
    async (_kind, mutation) => {
      const { database } = await createFixture();
      try {
        await applyHistoricalRetentionMigrations({
          database: database.client.db,
          migrationsFolder,
        });
        await database.client.query(mutation, []);
        const before = await protectedHistoricalEvidence(database);
        await expect(
          applyMigrations({ database: database.client.db, migrationsFolder }),
        ).rejects.toThrow();
        await expect(
          applyHistoricalRetentionMigrations({ database: database.client.db, migrationsFolder }),
        ).rejects.toThrow();
        expect(await protectedHistoricalEvidence(database)).toEqual(before);
        expect(await history(database)).toHaveLength(40);
      } finally {
        await dispose(database);
      }
    },
    30_000,
  );

  it.each(["retired model", "active product price", "predecessor duration", "funded account"])(
    "rejects malformed or unreviewed %s state atomically",
    async (kind) => {
      const { database, ids } = await createFixture();
      try {
        if (kind === "retired model")
          await database.client.query(
            "UPDATE challenge_models SET model_name=model_name||' unreviewed' WHERE model_code='PIPZORA_PULSE'",
            [],
          );
        if (kind === "active product price")
          await database.client.query(
            "UPDATE challenge_products SET base_price=10 WHERE billing_kind='WEEKLY' AND account_size=10000",
            [],
          );
        if (kind === "predecessor duration")
          await database.client.query(
            "UPDATE challenge_model_rule_versions SET duration_days=31 WHERE id=$1",
            [ids["canonicalRule"]],
          );
        if (kind === "funded account")
          await database.client.query(
            "INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at) VALUES($1,$2,$1::uuid::text,'FUNDED','USD',5000,5000,5000,0,0,'ACTIVE','{}',1,now(),now())",
            [randomUUID(), ids["user"]],
          );
        const before = await protectedHistoricalEvidence(database);
        await expect(
          applyHistoricalRetentionMigrations({ database: database.client.db, migrationsFolder }),
        ).rejects.toThrow();
        expect(await protectedHistoricalEvidence(database)).toEqual(before);
        await noCompatibilityMarker(database);
      } finally {
        await dispose(database);
      }
    },
    30_000,
  );

  it("keeps fresh databases on the original standard lineage and rejects compatibility mixing", async () => {
    const database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
    try {
      expect(await history(database)).toHaveLength(48);
      await noCompatibilityMarker(database);
      expect(
        (
          await database.client.query(
            "SELECT count(*)::int AS n FROM challenge_products WHERE status='ACTIVE'",
            [],
          )
        ).rows,
      ).toEqual([{ n: 5 }]);
      await expect(
        applyHistoricalRetentionMigrations({ database: database.client.db, migrationsFolder }),
      ).rejects.toThrow(/exactly 0000/);
      await applyMigrations({ database: database.client.db, migrationsFolder });
      expect(await history(database)).toHaveLength(48);
    } finally {
      await dispose(database);
    }
  }, 30_000);
});
