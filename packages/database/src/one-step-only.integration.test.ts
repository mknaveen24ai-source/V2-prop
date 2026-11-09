import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigrations } from "./migrations/migrate.js";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";
import { withTransaction } from "./transactions/index.js";

const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
const NOW = new Date("2026-10-27T08:00:00.000Z");
const TABLES = [
  "challenge_models",
  "challenge_products",
  "challenges",
  "coupon_challenge_types",
] as const;

const databases: IsolatedTestDatabase[] = [];
async function create(folder: string): Promise<IsolatedTestDatabase> {
  const database = await createIsolatedTestDatabase({
    authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
    migrationsFolder: folder,
  });
  databases.push(database);
  return database;
}

/** A reviewed historical prefix: before 0058 by default; through 0063 before Two-Step restoration. */
async function createCheckpointFolder(lastIndex = 57): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "one-step-only-pre58-"));
  await mkdir(join(folder, "meta"));
  const journal = JSON.parse(
    await readFile(join(migrationsFolder, "meta/_journal.json"), "utf8"),
  ) as { entries: { idx: number; tag: string }[] };
  const entries = journal.entries.filter(({ idx }) => idx <= lastIndex);
  await writeFile(join(folder, "meta/_journal.json"), JSON.stringify({ ...journal, entries }));
  await Promise.all(
    entries.map(({ tag }) =>
      copyFile(join(migrationsFolder, `${tag}.sql`), join(folder, `${tag}.sql`)),
    ),
  );
  return folder;
}

let checkpointFolder: string;
let oneStepFolder: string;
beforeAll(async () => {
  checkpointFolder = await createCheckpointFolder();
  oneStepFolder = await createCheckpointFolder(63);
}, 30_000);
afterAll(async () => {
  for (const database of databases) {
    await database.close();
    await database.destroy();
  }
  await rm(checkpointFolder, { recursive: true, force: true });
  await rm(oneStepFolder, { recursive: true, force: true });
});

/** A retired non-One-Step model with its rule version, phase rule and product, as an older
 * deployment could hold them. All copied from the real One-Step rows so every constraint holds. */
async function seedStrayCatalog(database: IsolatedTestDatabase): Promise<string> {
  const modelId = randomUUID();
  await withTransaction(database.client.pool, async (tx) => {
    await tx.query(
      `INSERT INTO challenge_models(id,model_code,model_number,model_name,challenge_type,status,created_at,updated_at)
       VALUES($1,'PROP_VENTURAS_STRAY_TWO_STEP',24,'Stray two-step','TWO_STEP','RETIRED',$2,$2)`,
      [modelId, NOW],
    );
    const ruleId = randomUUID();
    await tx.query(
      `CREATE TEMP TABLE stray_rule ON COMMIT DROP AS
         SELECT * FROM challenge_model_rule_versions WHERE rule_version=3`,
      [],
    );
    await tx.query("UPDATE stray_rule SET id=$1, model_id=$2", [ruleId, modelId]);
    await tx.query("INSERT INTO challenge_model_rule_versions SELECT * FROM stray_rule", []);
    await tx.query(
      `CREATE TEMP TABLE stray_phase ON COMMIT DROP AS
         SELECT p.* FROM challenge_model_phase_rules p JOIN challenge_model_rule_versions v
           ON v.id=p.rule_version_id WHERE v.rule_version=3 AND v.model_id<>$1`,
      [modelId],
    );
    await tx.query("UPDATE stray_phase SET id=gen_random_uuid(), rule_version_id=$1", [ruleId]);
    await tx.query("INSERT INTO challenge_model_phase_rules SELECT * FROM stray_phase", []);
    await tx.query(
      `CREATE TEMP TABLE stray_product ON COMMIT DROP AS
         SELECT * FROM challenge_products WHERE account_size=10000`,
      [],
    );
    await tx.query(
      `UPDATE stray_product SET id=gen_random_uuid(), model_id=$1, model_rule_version_id=$2,
         challenge_type='TWO_STEP', status='RETIRED'`,
      [modelId, ruleId],
    );
    await tx.query("INSERT INTO challenge_products SELECT * FROM stray_product", []);
  });
  return modelId;
}

async function catalogCounts(database: IsolatedTestDatabase) {
  return (
    await database.client.query(
      `SELECT (SELECT count(*)::int FROM challenge_models) AS models,
              (SELECT count(*)::int FROM challenge_model_rule_versions) AS rules,
              (SELECT count(*)::int FROM challenge_model_phase_rules) AS phases,
              (SELECT count(*)::int FROM challenge_products) AS products,
              (SELECT count(*)::int FROM display_id_counters
                WHERE namespace IN ('CHALLENGE_2S','CHALLENGE_3S')) AS retired_counters`,
      [],
    )
  ).rows[0];
}

describe("migration 0058 makes the database One-Step only", () => {
  it("allows only ONE_STEP in every challenge_type constraint and keeps no retired counters", async () => {
    const database = await create(oneStepFolder);
    expect(
      (
        await database.client.query(
          `SELECT conrelid::regclass::text AS table_name,pg_get_constraintdef(oid) AS definition,convalidated
             FROM pg_constraint WHERE conname = ANY($1::text[]) ORDER BY 1`,
          [TABLES.map((table) => `${table}_challenge_type_check`)],
        )
      ).rows,
    ).toEqual(
      TABLES.map((table) => ({
        table_name: table,
        definition: "CHECK ((challenge_type = 'ONE_STEP'::text))",
        convalidated: true,
      })),
    );
    for (const type of ["TWO_STEP", "THREE_STEP"]) {
      await expect(
        database.client.query("UPDATE challenge_models SET challenge_type=$1", [type]),
      ).rejects.toMatchObject({ code: "23514" });
      await expect(
        database.client.query("UPDATE challenge_products SET challenge_type=$1", [type]),
      ).rejects.toMatchObject({ code: "23514" });
      await expect(
        database.client.query(
          `INSERT INTO challenges(id,user_id,challenge_order_id,challenge_type,original_account_size,
             product_version,current_phase_number,status,created_at)
           VALUES($1,$2,$3,$4,10000,1,1,'ACTIVE',$5)`,
          [randomUUID(), randomUUID(), randomUUID(), type, NOW],
        ),
      ).rejects.toMatchObject({ code: "23514" });
      await expect(
        database.client.query(
          "INSERT INTO coupon_challenge_types(coupon_id,challenge_type) VALUES($1,$2)",
          [randomUUID(), type],
        ),
      ).rejects.toMatchObject({ code: "23514" });
    }
    expect(await catalogCounts(database)).toEqual({
      models: 1,
      rules: 4,
      phases: 4,
      products: 5,
      retired_counters: 0,
    });
    expect(
      (
        await database.client.query(
          "SELECT namespace FROM display_id_counters WHERE namespace LIKE 'CHALLENGE_%' ORDER BY 1",
          [],
        )
      ).rows,
    ).toEqual([{ namespace: "CHALLENGE_1S" }]);
  }, 60_000);

  it("removes a populated database's retired catalog rows and counters, keeping only the One-Step model", async () => {
    const database = await create(checkpointFolder);
    await seedStrayCatalog(database);
    expect(await catalogCounts(database)).toEqual({
      models: 2,
      rules: 4,
      phases: 4,
      products: 6,
      retired_counters: 2,
    });
    const kept = (
      await database.client.query(
        "SELECT id,model_code FROM challenge_models WHERE model_code='PROP_VENTURAS_ONE_STEP'",
        [],
      )
    ).rows;
    await applyMigrations({ database: database.client.db, migrationsFolder: oneStepFolder });
    expect(await catalogCounts(database)).toEqual({
      models: 1,
      rules: 4,
      phases: 4,
      products: 5,
      retired_counters: 0,
    });
    expect(
      (
        await database.client.query(
          "SELECT id,model_code FROM challenge_models WHERE model_code='PROP_VENTURAS_ONE_STEP'",
          [],
        )
      ).rows,
    ).toEqual(kept);
    // Replaying the runner is a no-op.
    await applyMigrations({ database: database.client.db, migrationsFolder: oneStepFolder });
    expect(
      (
        await database.client.query(
          "SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations",
          [],
        )
      ).rows,
    ).toEqual([{ n: 64 }]);
  }, 90_000);

  it("refuses to run while a coupon is still restricted to a retired type, changing nothing", async () => {
    const database = await create(checkpointFolder);
    await seedStrayCatalog(database);
    const admin = randomUUID();
    const coupon = randomUUID();
    await database.client.query(
      `INSERT INTO admin_identities(id,email_normalized,email_original,display_name,role,status,created_at,updated_at)
       VALUES($1,$2,$2,'Synthetic migration fixture','SUPER_ADMIN','ACTIVE',$3,$3)`,
      [admin, `${admin}@one-step.test`, NOW],
    );
    await database.client.query(
      `INSERT INTO coupons(id,code_normalized,code_display,discount_type,discount_value,active,global_usage_limit,usage_count,reuse_policy,created_by_admin_id,created_at,updated_at)
       VALUES($1,'TWOSTEPONLY','TwoStepOnly','PERCENTAGE',10,true,10,0,'REUSABLE',$2,$3,$3)`,
      [coupon, admin, NOW],
    );
    await database.client.query(
      "INSERT INTO coupon_challenge_types(coupon_id,challenge_type) VALUES($1,'TWO_STEP')",
      [coupon],
    );
    const before = await catalogCounts(database);
    await expect(
      applyMigrations({ database: database.client.db, migrationsFolder: oneStepFolder }),
    ).rejects.toMatchObject({
      cause: { message: expect.stringContaining("ONE_STEP_ONLY_COUPON_TYPES_PRESENT") as string },
    });
    expect(await catalogCounts(database)).toEqual(before);
    expect(
      (
        await database.client.query(
          "SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations",
          [],
        )
      ).rows,
    ).toEqual([{ n: 58 }]);
  }, 90_000);

  it("refuses to delete a retired model that anything still references, changing nothing", async () => {
    const database = await create(checkpointFolder);
    const modelId = await seedStrayCatalog(database);
    await database.client.query(
      `INSERT INTO challenge_inventory_windows
         (id,name,model_id,account_size,mode,overlap_mode,priority_rank,allocated_quantity,
          sold_quantity,reserved_quantity,start_at,end_at,reservation_duration_minutes,
          low_stock_threshold_percent,status,visibility,created_at,updated_at,version)
       VALUES ($1,'Referenced stray window',$2,10000,'LIMITED','ADDITIVE',NULL,10,0,0,$3,NULL,10,10,
               'ENDED','HIDDEN',$3,$3,0)`,
      [randomUUID(), modelId, NOW],
    );
    const before = await catalogCounts(database);
    await expect(
      applyMigrations({ database: database.client.db, migrationsFolder: oneStepFolder }),
    ).rejects.toMatchObject({ cause: { code: "23503" } });
    expect(await catalogCounts(database)).toEqual(before);
    expect(
      (
        await database.client.query(
          "SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations",
          [],
        )
      ).rows,
    ).toEqual([{ n: 58 }]);
  }, 90_000);
});
