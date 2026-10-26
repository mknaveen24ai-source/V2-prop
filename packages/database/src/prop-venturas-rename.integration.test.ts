import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigrations } from "./migrations/migrate.js";
import { setBalanceMutationSource } from "./operations/index.js";
import {
  applyPropVenturasRenameMigration,
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";
import { withTransaction } from "./transactions/index.js";

// Migration 0057 retires the previous product name from the database. This suite necessarily
// names that brand: it proves nothing carrying it survives the full chain, and exercises the
// migration against a populated 0056 checkpoint whose objects and rows were created by the
// applied migrations under the old name.
const OLD_BRAND = "pipzora";
const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
const NOW = new Date("2026-10-12T08:00:00Z");
let checkpointFolder: string;

const databases: IsolatedTestDatabase[] = [];
async function create(folder: string): Promise<IsolatedTestDatabase> {
  const database = await createIsolatedTestDatabase({
    authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
    migrationsFolder: folder,
  });
  databases.push(database);
  return database;
}

/** The chain exactly as it stood before 0057 (journal entries 0000-0056). */
async function createCheckpointFolder(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "prop-venturas-rename-pre57-"));
  await mkdir(join(folder, "meta"));
  const journal = JSON.parse(
    await readFile(join(migrationsFolder, "meta/_journal.json"), "utf8"),
  ) as { entries: { idx: number; tag: string }[] };
  const entries = journal.entries.filter(({ idx }) => idx < 57);
  await writeFile(join(folder, "meta/_journal.json"), JSON.stringify({ ...journal, entries }));
  await Promise.all(
    entries.map(({ tag }) =>
      copyFile(join(migrationsFolder, `${tag}.sql`), join(folder, `${tag}.sql`)),
    ),
  );
  return folder;
}

beforeAll(async () => {
  checkpointFolder = await createCheckpointFolder();
}, 30_000);
afterAll(async () => {
  for (const database of databases) {
    await database.close();
    await database.destroy();
  }
  await rm(checkpointFolder, { recursive: true, force: true });
});

/** Every catalog place a database object can carry a name or source text, case-insensitively. */
async function previousBrandInCatalog(database: IsolatedTestDatabase): Promise<string[]> {
  const pattern = `%${OLD_BRAND}%`;
  const queries: Record<string, string> = {
    functionNameOrSource: `SELECT n.nspname||'.'||p.proname AS hit FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname NOT IN ('pg_catalog','information_schema')
        AND (p.proname ILIKE $1 OR p.prosrc ILIKE $1
          OR CASE WHEN p.prokind IN ('f','p') THEN pg_get_functiondef(p.oid) ILIKE $1 ELSE false END)`,
    functionSettings: `SELECT p.proname AS hit FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND p.proconfig::text ILIKE $1`,
    relations: `SELECT n.nspname||'.'||c.relname AS hit FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relname ILIKE $1`,
    schemas: `SELECT nspname AS hit FROM pg_namespace WHERE nspname ILIKE $1`,
    triggers: `SELECT tgrelid::regclass::text||'.'||tgname AS hit FROM pg_trigger WHERE NOT tgisinternal AND (tgname ILIKE $1 OR pg_get_triggerdef(oid) ILIKE $1)`,
    constraints: `SELECT conrelid::regclass::text||'.'||conname AS hit FROM pg_constraint WHERE conname ILIKE $1 OR pg_get_constraintdef(oid) ILIKE $1`,
    indexes: `SELECT schemaname||'.'||indexname AS hit FROM pg_indexes WHERE indexname ILIKE $1 OR indexdef ILIKE $1`,
    types: `SELECT n.nspname||'.'||t.typname AS hit FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE t.typname ILIKE $1`,
    enumLabels: `SELECT e.enumlabel AS hit FROM pg_enum e WHERE e.enumlabel ILIKE $1`,
    policies: `SELECT polrelid::regclass::text||'.'||polname AS hit FROM pg_policy
      WHERE polname ILIKE $1 OR pg_get_expr(polqual,polrelid) ILIKE $1 OR pg_get_expr(polwithcheck,polrelid) ILIKE $1`,
    views: `SELECT schemaname||'.'||viewname AS hit FROM pg_views WHERE schemaname NOT IN ('pg_catalog','information_schema') AND (viewname ILIKE $1 OR definition ILIKE $1)`,
    materializedViews: `SELECT schemaname||'.'||matviewname AS hit FROM pg_matviews WHERE matviewname ILIKE $1 OR definition ILIKE $1`,
    columnDefaults: `SELECT adrelid::regclass::text AS hit FROM pg_attrdef WHERE pg_get_expr(adbin,adrelid) ILIKE $1`,
    columns: `SELECT table_name||'.'||column_name AS hit FROM information_schema.columns WHERE table_schema NOT IN ('pg_catalog','information_schema') AND column_name ILIKE $1`,
    rules: `SELECT tablename||'.'||rulename AS hit FROM pg_rules WHERE rulename ILIKE $1 OR definition ILIKE $1`,
    eventTriggers: `SELECT evtname AS hit FROM pg_event_trigger WHERE evtname ILIKE $1`,
    extensions: `SELECT extname AS hit FROM pg_extension WHERE extname ILIKE $1`,
    roles: `SELECT rolname AS hit FROM pg_roles WHERE rolname ILIKE $1`,
    comments: `SELECT objoid::text AS hit FROM pg_description WHERE description ILIKE $1`,
  };
  const hits: string[] = [];
  for (const [kind, text] of Object.entries(queries)) {
    const result = await database.client.query<{ hit: string }>(text, [pattern]);
    for (const row of result.rows) hits.push(`${kind}: ${row.hit}`);
  }
  return hits;
}

/** Every text/jsonb value in the application schema, so no stored value can hide a brand. */
async function previousBrandInData(database: IsolatedTestDatabase): Promise<string[]> {
  const columns = await database.client.query<{ table_name: string; column_name: string }>(
    `SELECT c.table_name,c.column_name FROM information_schema.columns c
       JOIN information_schema.tables t ON t.table_schema=c.table_schema AND t.table_name=c.table_name
      WHERE c.table_schema='public' AND t.table_type='BASE TABLE'
        AND c.data_type IN ('text','character varying','character','jsonb','json','ARRAY')
      ORDER BY c.table_name,c.column_name`,
    [],
  );
  const hits: string[] = [];
  for (const { table_name, column_name } of columns.rows) {
    if (!/^[a-z_0-9]+$/.test(table_name) || !/^[a-z_0-9]+$/.test(column_name))
      throw new Error("Unexpected identifier in the application schema");
    const count = await database.client.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM public."${table_name}" WHERE "${column_name}"::text ILIKE $1`,
      [`%${OLD_BRAND}%`],
    );
    if (count.rows[0]!.n !== "0") hits.push(`${table_name}.${column_name}: ${count.rows[0]!.n}`);
  }
  return hits;
}

async function functionSources(database: IsolatedTestDatabase) {
  const result = await database.client.query<{
    signature: string;
    prosrc: string;
    owner: string;
    acl: string | null;
    definition: string;
  }>(
    `SELECT p.proname||'('||pg_get_function_identity_arguments(p.oid)||')' AS signature,p.prosrc,
            pg_get_userbyid(p.proowner) AS owner,p.proacl::text AS acl,pg_get_functiondef(p.oid) AS definition
       FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='public' AND p.prokind IN ('f','p') ORDER BY 1`,
    [],
  );
  return new Map(result.rows.map((row) => [row.signature, row]));
}

describe("migration 0057 retires the previous product name from the database", () => {
  it("leaves no catalog object name, function source, stored value or model row carrying it after the full chain", async () => {
    const database = await create(migrationsFolder);
    expect(await previousBrandInCatalog(database)).toEqual([]);
    expect(await previousBrandInData(database)).toEqual([]);
    expect(
      (
        await database.client.query(
          "SELECT model_code,model_name,model_number,challenge_type,status FROM challenge_models",
          [],
        )
      ).rows,
    ).toEqual([
      {
        model_code: "PROP_VENTURAS_ONE_STEP",
        model_name: "Prop Venturas One-Step",
        model_number: 25,
        challenge_type: "ONE_STEP",
        status: "ACTIVE",
      },
    ]);
    expect(
      (
        await database.client.query(
          "SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations",
          [],
        )
      ).rows,
    ).toEqual([{ n: 58 }]);
    expect(
      (
        await database.client.query(
          `SELECT to_regprocedure('public.prop_venturas_risk_now()') IS NOT NULL AS clock,
                  to_regprocedure('public.${OLD_BRAND}_risk_now()') IS NOT NULL AS legacy_clock`,
          [],
        )
      ).rows,
    ).toEqual([{ clock: true, legacy_clock: false }]);
  }, 60_000);

  it("reads the renamed transaction setting and ignores the previous one", async () => {
    const database = await create(migrationsFolder);
    const user = randomUUID();
    const account = randomUUID();
    await database.client.query(
      "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,424242,'rename@test.example','rename@test.example','ACTIVE',$2,$2)",
      [user, NOW],
    );
    await database.client.query(
      `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,
         floating_pnl_snapshot,realized_pnl_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at)
       VALUES($1::uuid,$2,$1::uuid::text,'CHALLENGE','USD',5000,5000,5000,0,0,'ACTIVE','{}',1,$3,$3)`,
      [account, user, NOW],
    );
    const source = JSON.stringify({
      tradingAccountId: account,
      sourceType: "ADMIN_BALANCE_ADJUSTMENT",
      sourceEventId: randomUUID(),
    });
    // A marker written under the previous setting name authorises nothing.
    await expect(
      withTransaction(database.client.pool, async (tx) => {
        await tx.query("SELECT set_config($1,$2,true)", [
          `${OLD_BRAND}.balance_mutation_source`,
          source,
        ]);
        await tx.query("UPDATE trading_accounts SET balance=5001 WHERE id=$1", [account]);
      }),
    ).rejects.toThrow("Balance change requires an account-bound business source");
    // The production writer (TypeScript) and the recreated SQL guard agree on the new name.
    await withTransaction(database.client.pool, async (tx) => {
      await setBalanceMutationSource(tx, {
        tradingAccountId: account,
        sourceType: "ADMIN_BALANCE_ADJUSTMENT",
        sourceEventId: randomUUID(),
      });
      await tx.query("UPDATE trading_accounts SET balance=5001 WHERE id=$1", [account]);
    });
    expect(
      (
        await database.client.query(
          "SELECT balance_version::text,source_type FROM balance_mutations WHERE trading_account_id=$1 ORDER BY balance_version",
          [account],
        )
      ).rows,
    ).toEqual([
      { balance_version: "0", source_type: "INITIAL_ACCOUNT" },
      { balance_version: "1", source_type: "ADMIN_BALANCE_ADJUSTMENT" },
    ]);
  }, 60_000);

  it("upgrades a populated 0056 database: identical logic, kept owners and grants, kept keys and purchase evidence", async () => {
    const database = await create(checkpointFolder);
    const adminId = randomUUID();
    const userId = randomUUID();
    const challengeAccount = randomUUID();
    const draftCompetition = randomUUID();
    const activeCompetition = randomUUID();
    const competitionAccount = randomUUID();
    const purchasedSnapshot = {
      schemaVersion: 2,
      modelId: `${OLD_BRAND.toUpperCase()}_ONE_STEP`,
      dailyLossPercent: "2.00000000",
    };
    const rules = (schema: string) => ({
      schema,
      version: 1,
      startingBalance: "10000.00000000",
      currency: "USD",
    });
    const oldRules = rules(`${OLD_BRAND.toUpperCase()}_COMPETITION_RULES`);
    await database.client.query(
      `INSERT INTO admin_identities(id,email_normalized,email_original,display_name,role,status,created_at,updated_at)
       VALUES($1,'rename-admin@test.example','rename-admin@test.example','Rename admin','ADMIN','ACTIVE',$2,$2)`,
      [adminId, NOW],
    );
    await database.client.query(
      "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,535353,'rename-user@test.example','rename-user@test.example','ACTIVE',$2,$2)",
      [userId, NOW],
    );
    const account = (id: string, purpose: string, snapshot: unknown) =>
      database.client.query(
        `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,
           floating_pnl_snapshot,realized_pnl_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at)
         VALUES($1::uuid,$2,$1::uuid::text,$3,'USD',10000,10000,10000,0,0,'ACTIVE',$4::jsonb,1,$5,$5)`,
        [id, userId, purpose, JSON.stringify(snapshot), NOW],
      );
    await account(challengeAccount, "CHALLENGE", purchasedSnapshot);
    await account(competitionAccount, "COMPETITION", oldRules);
    for (const [id, slug] of [
      [draftCompetition, "rename-draft"],
      [activeCompetition, "rename-active"],
    ] as const) {
      await database.client.query(
        `INSERT INTO competitions(id,public_competition_id,slug,title,description,status,visibility,start_mode,
           registration_opens_at,registration_closes_at,scheduled_start_at,duration_seconds,current_rule_version,
           created_by_admin_id,created_at,updated_at)
         VALUES($1,$2,$2,'Rename test','Rename test','DRAFT','PUBLIC','FIXED_SCHEDULE',$3,$4,$5,86400,1,$6,$3,$3)`,
        [
          id,
          slug,
          NOW,
          new Date(NOW.getTime() + 3_600_000),
          new Date(NOW.getTime() + 7_200_000),
          adminId,
        ],
      );
      await database.client.query(
        `INSERT INTO competition_rule_versions(id,competition_id,version,rule_snapshot,change_summary,created_by_admin_id,created_at)
         VALUES($1,$2,1,$3::jsonb,'Initial rules',$4,$5)`,
        [randomUUID(), id, JSON.stringify(oldRules), adminId, NOW],
      );
    }
    // A started competition's rules are locked by trigger: the migration must still reach them.
    await database.client.query(
      "UPDATE competitions SET status='ACTIVE',starts_at=$2,ends_at=$3 WHERE id=$1",
      [activeCompetition, NOW, new Date(NOW.getTime() + 86_400_000)],
    );
    await expect(
      database.client.query(
        "UPDATE competition_rule_versions SET change_summary='locked edit' WHERE competition_id=$1",
        [activeCompetition],
      ),
    ).rejects.toThrow("COMPETITION_RULES_LOCKED");

    const before = await functionSources(database);
    const historicalBefore = (
      await database.client.query(
        `SELECT jsonb_build_object('challengeAccount',(SELECT to_jsonb(t) FROM trading_accounts t WHERE id=$1),
           'journal',(SELECT jsonb_agg(to_jsonb(m) ORDER BY trading_account_id,balance_version) FROM balance_mutations m)) AS row`,
        [challengeAccount],
      )
    ).rows;
    const modelBefore = (
      await database.client.query<{ id: string }>(
        `SELECT id FROM challenge_models WHERE model_code='${OLD_BRAND.toUpperCase()}_ONE_STEP'`,
        [],
      )
    ).rows;
    expect(modelBefore).toHaveLength(1);
    expect(await previousBrandInCatalog(database)).not.toEqual([]);

    await applyMigrations({ database: database.client.db, migrationsFolder });

    // Identical logic: every recreated source differs from the installed one only by the two
    // documented token substitutions, and every renamed function keeps its source untouched.
    const after = await functionSources(database);
    const expectedName = (name: string) => name.replace(/^pipzora_/, "prop_venturas_");
    let recreated = 0;
    let renamed = 0;
    for (const [name, original] of before) {
      const next = after.get(expectedName(name));
      expect(next, name).toBeDefined();
      const expectedSource = original.prosrc
        .replaceAll(`${OLD_BRAND}_risk_now`, "prop_venturas_risk_now")
        .replaceAll(`${OLD_BRAND}.`, "prop_venturas.");
      expect(next!.prosrc, name).toBe(expectedSource);
      expect(next!.owner, name).toBe(original.owner);
      expect(next!.acl, name).toBe(original.acl);
      if (expectedSource !== original.prosrc) recreated += 1;
      if (expectedName(name) !== name) renamed += 1;
    }
    expect(renamed).toBe(14);
    expect(recreated).toBe(19);
    expect(after.size).toBe(before.size);
    expect(await previousBrandInCatalog(database)).toEqual([]);
    // The only stored values still naming the old brand are historical evidence: the purchased
    // snapshot and the provisioning-time copies of the two account snapshots (never validated).
    expect(await previousBrandInData(database)).toEqual([
      "account_day_authorities.diagnostic: 2",
      "trading_accounts.rule_snapshot: 1",
    ]);

    // Catalog: renamed in place; the md5-derived primary key is untouched.
    expect(
      (
        await database.client.query(
          "SELECT id,model_code,model_name FROM challenge_models WHERE model_code='PROP_VENTURAS_ONE_STEP'",
          [],
        )
      ).rows,
    ).toEqual([
      {
        id: modelBefore[0]!.id,
        model_code: "PROP_VENTURAS_ONE_STEP",
        model_name: "Prop Venturas One-Step",
      },
    ]);

    // Competition rules: tag rewritten everywhere it is validated, every other key unchanged,
    // the lock trigger is back in force.
    const newRules = rules("PROP_VENTURAS_COMPETITION_RULES");
    expect(
      (
        await database.client.query(
          "SELECT rule_snapshot FROM competition_rule_versions ORDER BY competition_id",
          [],
        )
      ).rows.map((row) => row["rule_snapshot"] as unknown),
    ).toEqual([newRules, newRules]);
    expect(
      (
        await database.client.query("SELECT rule_snapshot FROM trading_accounts WHERE id=$1", [
          competitionAccount,
        ])
      ).rows,
    ).toEqual([{ rule_snapshot: newRules }]);
    expect(
      (
        await database.client.query(
          "SELECT tgenabled FROM pg_trigger WHERE tgname='competition_rule_versions_lock'",
          [],
        )
      ).rows,
    ).toEqual([{ tgenabled: "O" }]);
    await expect(
      database.client.query(
        "UPDATE competition_rule_versions SET change_summary='locked edit' WHERE competition_id=$1",
        [activeCompetition],
      ),
    ).rejects.toThrow("COMPETITION_RULES_LOCKED");

    // Purchase evidence is historical truth: the old code inside a purchased snapshot, the
    // balance journal and the account row are byte-identical.
    expect(
      (
        await database.client.query(
          `SELECT jsonb_build_object('challengeAccount',(SELECT to_jsonb(t) FROM trading_accounts t WHERE id=$1),
             'journal',(SELECT jsonb_agg(to_jsonb(m) ORDER BY trading_account_id,balance_version) FROM balance_mutations m)) AS row`,
          [challengeAccount],
        )
      ).rows,
    ).toEqual(historicalBefore);
    expect(
      (
        await database.client.query("SELECT rule_snapshot FROM trading_accounts WHERE id=$1", [
          challengeAccount,
        ])
      ).rows,
    ).toEqual([{ rule_snapshot: purchasedSnapshot }]);

    // Replaying the runner is a no-op.
    await applyMigrations({ database: database.client.db, migrationsFolder });
    expect(
      (
        await database.client.query(
          "SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations",
          [],
        )
      ).rows,
    ).toEqual([{ n: 58 }]);
    expect(await functionSources(database)).toEqual(after);
  }, 90_000);

  it("renames the historical-retention ledger schema and its tables when a database carries it", async () => {
    const database = await create(checkpointFolder);
    await database.client.query(
      `CREATE SCHEMA ${OLD_BRAND}_migrations;
       CREATE TABLE ${OLD_BRAND}_migrations.lineage(lineage text PRIMARY KEY);
       INSERT INTO ${OLD_BRAND}_migrations.lineage VALUES('historical-retention-v1')`,
      [],
    );
    // The standard runner deliberately refuses a database with a compatibility ledger, so the
    // real 0057 file is replayed directly (what a reviewed compatibility plan would do).
    await applyPropVenturasRenameMigration(database, migrationsFolder);
    expect(
      (
        await database.client.query(
          `SELECT to_regclass('prop_venturas_migrations.lineage') IS NOT NULL AS renamed,
                  EXISTS(SELECT 1 FROM pg_namespace WHERE nspname='${OLD_BRAND}_migrations') AS legacy`,
          [],
        )
      ).rows,
    ).toEqual([{ renamed: true, legacy: false }]);
    expect(
      (await database.client.query("SELECT lineage FROM prop_venturas_migrations.lineage", []))
        .rows,
    ).toEqual([{ lineage: "historical-retention-v1" }]);
  }, 60_000);

  it.each([
    [
      "both ledger schemas exist",
      `CREATE SCHEMA ${OLD_BRAND}_migrations; CREATE SCHEMA prop_venturas_migrations`,
      "PROP_VENTURAS_RENAME_LEDGER_SCHEMA_CONFLICT",
    ],
    [
      "a function source carries the brand in a form the rename does not map",
      `CREATE FUNCTION public.rename_probe() RETURNS text LANGUAGE sql AS $$ SELECT '${OLD_BRAND.toUpperCase()}_UNMAPPED' $$`,
      "PROP_VENTURAS_RENAME_UNMAPPED_REFERENCE",
    ],
    [
      "an object name carries the brand and nothing renames it",
      `CREATE TABLE public.${OLD_BRAND}_stray(id integer)`,
      "PROP_VENTURAS_RENAME_INCOMPLETE",
    ],
  ])(
    "refuses to commit a partial rename when %s",
    async (_label, setup, code) => {
      const database = await create(checkpointFolder);
      await database.client.query(setup, []);
      const before = await functionSources(database);
      await expect(applyPropVenturasRenameMigration(database, migrationsFolder)).rejects.toThrow(
        code,
      );
      // Atomic: no function was renamed or recreated, the lock trigger was never left disabled.
      expect(await functionSources(database)).toEqual(before);
      expect(
        (
          await database.client.query(
            "SELECT tgenabled FROM pg_trigger WHERE tgname='competition_rule_versions_lock'",
            [],
          )
        ).rows,
      ).toEqual([{ tgenabled: "O" }]);
      expect(
        (await database.client.query("SELECT model_code FROM challenge_models", [])).rows,
      ).toEqual([{ model_code: `${OLD_BRAND.toUpperCase()}_ONE_STEP` }]);
    },
    60_000,
  );
});
