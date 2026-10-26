import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withTransaction } from "./transactions/index.js";
import { applyMigrations } from "./migrations/migrate.js";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  seedWeeklyTradingFixture,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";

const folder = fileURLToPath(new URL("./migrations", import.meta.url));
// Most tests create a disposable database and replay the full migration chain.
describe("BR003 unlimited evaluation forward upgrade", { timeout: 30000 }, () => {
  let temporary: string, preRename: string, database: IsolatedTestDatabase;
  beforeAll(async () => {
    temporary = await mkdtemp(join(tmpdir(), "br003-upgrade-"));
    await mkdir(join(temporary, "meta"));
    const journal = JSON.parse(await readFile(join(folder, "meta/_journal.json"), "utf8")) as {
      entries: { idx: number; tag: string }[];
    };
    // The chain as it stood before migration 0057 renames the brand. The 0047 text is re-executed
    // below as a replay check and names the pre-rename model, so it is only meaningful here.
    preRename = await mkdtemp(join(tmpdir(), "br003-pre57-"));
    await mkdir(join(preRename, "meta"));
    const preRenameEntries = journal.entries.filter((e) => e.idx < 57);
    for (const e of preRenameEntries)
      await copyFile(join(folder, e.tag + ".sql"), join(preRename, e.tag + ".sql"));
    await writeFile(
      join(preRename, "meta/_journal.json"),
      JSON.stringify({ ...journal, entries: preRenameEntries }),
    );
    journal.entries = journal.entries.filter((e) => e.idx < 47);
    for (const e of journal.entries)
      await copyFile(join(folder, e.tag + ".sql"), join(temporary, e.tag + ".sql"));
    await writeFile(join(temporary, "meta/_journal.json"), JSON.stringify(journal));
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder: temporary,
    });
  }, 30000);
  afterAll(async () => {
    if (database) {
      await database.close();
      await database.destroy();
    }
    if (temporary) await rm(temporary, { recursive: true, force: true });
    if (preRename) await rm(preRename, { recursive: true, force: true });
  });
  it("initializes a fresh installation with five unlimited version-3 weekly products", async () => {
    const fresh = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder: folder,
    });
    try {
      expect(
        (
          await fresh.client.query(
            `SELECT v.rule_version,v.duration_days,count(*)::int AS products
             FROM challenge_products p JOIN challenge_model_rule_versions v ON v.id=p.model_rule_version_id
             WHERE p.status='ACTIVE' AND p.billing_kind='WEEKLY' AND v.status='ACTIVE'
             GROUP BY v.rule_version,v.duration_days`,
            [],
          )
        ).rows,
      ).toEqual([{ rule_version: 3, duration_days: null, products: 5 }]);
      expect(
        (
          await fresh.client.query(
            "SELECT duration_days FROM challenge_model_rule_versions WHERE rule_version=2",
            [],
          )
        ).rows,
      ).toEqual([{ duration_days: 30 }]);
    } finally {
      await fresh.close();
      await fresh.destroy();
    }
  });
  it("versions prospective rules and preserves all existing evaluation records", async () => {
    const oldRules = (
      await database.client.query("SELECT * FROM challenge_model_rule_versions ORDER BY id", [])
    ).rows;
    const oldRule = oldRules.find((r) => r["status"] === "ACTIVE")!;
    const at = new Date("2026-10-19T12:00:00Z");
    await setDatabaseRiskClock(database, at);
    const id = randomUUID(),
      user = randomUUID();
    await database.client.query(
      "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,100,$2,$2,'ACTIVE',$3,$3)",
      [user, user + "@br003.test", at],
    );
    await database.client.query(
      `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at)
       VALUES($1::uuid,$2,$1::text,'CHALLENGE','USD',100000,100000,100000,0,0,'ACTIVE','{"durationDays":30,"dailyLossPercent":"2.00000000","overallLossPercent":"4.00000000","dailyReferenceMode":"EOD_CLOSED_BALANCE"}',2,$3,$3)`,
      [id, user, at],
    );
    const subscription = await seedWeeklyTradingFixture(database, id, at);
    await database.client.query(
      "UPDATE challenges SET challenge_model_id=$2,model_rule_version_id=$3,product_version=2 WHERE id=(SELECT evaluation_challenge_id FROM weekly_subscriptions WHERE id=$1)",
      [subscription, oldRule["model_id"], oldRule["id"]],
    );
    await database.client.query(
      "UPDATE challenge_phase_attempts SET started_at=$2::timestamptz-interval '90 days',deadline_at=$2::timestamptz-interval '60 days' WHERE trading_account_id=$1",
      [id, at],
    );
    await database.client.query(
      `INSERT INTO daily_risk_states(id,trading_account_id,broker_trading_day,reference_balance,reference_equity,daily_reference,daily_floor,reference_source,captured_at,rule_snapshot_version)
       VALUES($1,$2,'2026-10-19',100000,100000,100000,98000,'STARTING_BALANCE',$3,2)`,
      [randomUUID(), id, at],
    );
    await setDatabaseRiskClock(database, new Date("2026-10-19T23:58:01Z"));
    const fence = (
      await database.client.query<{ fence: string }>(
        "SELECT public.freeze_account_day($1) AS fence",
        [id],
      )
    ).rows[0]!.fence;
    expect(fence).not.toBeNull();
    await database.client.query("SELECT public.witness_account_day_fence($1,$2)", [id, fence]);
    await setDatabaseRiskClock(database, new Date("2026-10-20T00:00:05Z"));
    const capture = (
      await database.client.query<{ id: string }>(
        "SELECT public.capture_account_day_boundary($1,'2026-10-20') AS id",
        [id],
      )
    ).rows[0]!.id;
    expect(capture).not.toBeNull();
    const protectedTables = [
      "challenges",
      "challenge_phase_attempts",
      "account_events",
      "challenge_checkouts",
      "challenge_orders",
      "challenge_checkout_items",
      "challenge_order_items",
      "payments",
      "billing_periods",
      "weekly_subscriptions",
      "trading_accounts",
      "challenge_phases",
      "trade_executions",
      "drawdown_states",
      "funded_accounts",
      "risk_breaches",
      "daily_risk_states",
      "account_day_authorities",
      "risk_boundary_captures",
      "risk_boundary_quotes",
      "balance_mutations",
      "ledger_transactions",
      "ledger_entries",
    ];
    const before = new Map<string, unknown[]>();
    for (const table of protectedTables)
      before.set(
        table,
        (
          await database.client.query(
            `SELECT to_jsonb(t) AS row FROM ${table} t ORDER BY to_jsonb(t)::text`,
            [],
          )
        ).rows,
      );
    await applyMigrations({ database: database.client.db, migrationsFolder: preRename });
    expect(
      (
        await database.client.query(
          "SELECT duration_days,rule_version FROM challenge_model_rule_versions WHERE status='ACTIVE'",
          [],
        )
      ).rows,
    ).toEqual([{ duration_days: null, rule_version: 3 }]);
    const currentRule = (
      await database.client.query(
        "SELECT * FROM challenge_model_rule_versions WHERE status='ACTIVE'",
        [],
      )
    ).rows[0]!;
    const changedRuleFields = new Set([
      "id",
      "status",
      "rule_version",
      "duration_days",
      "effective_at",
      "created_at",
    ]);
    for (const [key, value] of Object.entries(oldRule))
      if (!changedRuleFields.has(key)) expect(currentRule[key], key).toEqual(value);
    const phases = await database.client.query(
      `SELECT to_jsonb(p)-'id'-'rule_version_id' AS rules
       FROM challenge_model_phase_rules p WHERE rule_version_id=$1 ORDER BY phase_number`,
      [currentRule["id"]],
    );
    expect(phases.rows).toEqual(
      (
        await database.client.query(
          `SELECT to_jsonb(p)-'id'-'rule_version_id' AS rules
           FROM challenge_model_phase_rules p WHERE rule_version_id=$1 ORDER BY phase_number`,
          [oldRule["id"]],
        )
      ).rows,
    );
    for (const table of protectedTables)
      expect(
        (
          await database.client.query(
            `SELECT to_jsonb(t) AS row FROM ${table} t ORDER BY to_jsonb(t)::text`,
            [],
          )
        ).rows,
        table,
      ).toEqual(before.get(table));
    const oldAfter = (
      await database.client.query("SELECT * FROM challenge_model_rule_versions WHERE id=$1", [
        oldRule["id"],
      ])
    ).rows[0];
    expect(oldAfter).toEqual({ ...oldRule, status: "SUPERSEDED" });
    const after = (
      await database.client.query("SELECT * FROM challenge_phase_attempts ORDER BY id", [])
    ).rows;
    const catalogAfter = await catalogState(database);
    await applyMigrations({ database: database.client.db, migrationsFolder: preRename });
    const sql = await readFile(join(folder, "0047_unlimited_evaluation_duration.sql"), "utf8");
    await withTransaction(database.client.pool, (tx) => tx.query(sql, []));
    expect(
      (await database.client.query("SELECT * FROM challenge_phase_attempts ORDER BY id", [])).rows,
    ).toEqual(after);
    expect(await catalogState(database)).toEqual(catalogAfter);
  });
  it("fails closed and rolls back when the active duration is unexpected", async () => {
    const db = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder: temporary,
    });
    try {
      await db.client.query(
        "UPDATE challenge_model_rule_versions SET duration_days=31 WHERE status='ACTIVE'",
        [],
      );
      const before = (
        await db.client.query("SELECT * FROM challenge_model_rule_versions ORDER BY id", [])
      ).rows;
      await expect(
        applyMigrations({ database: db.client.db, migrationsFolder: folder }),
      ).rejects.toThrow();
      expect(
        (await db.client.query("SELECT * FROM challenge_model_rule_versions ORDER BY id", [])).rows,
      ).toEqual(before);
      expect(
        (await db.client.query("SELECT count(*)::text AS count FROM account_events", [])).rows,
      ).toEqual([{ count: "0" }]);
    } finally {
      await db.close();
      await db.destroy();
    }
  });

  async function catalogState(db: IsolatedTestDatabase) {
    const state: Record<string, unknown> = {};
    for (const table of [
      "challenge_models",
      "challenge_model_rule_versions",
      "challenge_model_phase_rules",
      "challenge_products",
      "drizzle.__drizzle_migrations",
    ])
      state[table] = (
        await db.client.query(
          `SELECT to_jsonb(t) AS row FROM ${table} t ORDER BY to_jsonb(t)::text`,
          [],
        )
      ).rows;
    return state;
  }

  it.each([
    [
      "v3 product linked to v2",
      true,
      "UPDATE challenge_products SET model_rule_version_id=(SELECT id FROM challenge_model_rule_versions WHERE rule_version=2) WHERE account_size=10000",
    ],
    [
      "missing v3 phase",
      true,
      "DELETE FROM challenge_model_phase_rules WHERE rule_version_id=(SELECT id FROM challenge_model_rule_versions WHERE rule_version=3)",
    ],
    [
      "incorrect v3 phase",
      true,
      "UPDATE challenge_model_phase_rules SET profit_target_percent=13 WHERE rule_version_id=(SELECT id FROM challenge_model_rule_versions WHERE rule_version=3)",
    ],
    [
      "incorrect v3 non-duration field",
      true,
      "UPDATE challenge_model_rule_versions SET daily_loss_percent=3 WHERE rule_version=3",
    ],
    ["missing weekly product", false, "DELETE FROM challenge_products WHERE account_size=10000"],
    [
      "incorrect weekly identity",
      false,
      "UPDATE challenge_products SET id=gen_random_uuid() WHERE account_size=10000",
    ],
    [
      "incorrect weekly price",
      false,
      "UPDATE challenge_products SET base_price=10 WHERE account_size=10000",
    ],
    [
      "missing predecessor phase",
      false,
      "DELETE FROM challenge_model_phase_rules WHERE rule_version_id=(SELECT id FROM challenge_model_rule_versions WHERE rule_version=2)",
    ],
    [
      "unexpected predecessor duration",
      false,
      "UPDATE challenge_model_rule_versions SET duration_days=31 WHERE rule_version=2",
    ],
    [
      "inconsistent rule status",
      true,
      "UPDATE challenge_model_rule_versions SET status='DRAFT' WHERE rule_version=2",
    ],
    [
      "changed historical duration",
      true,
      "UPDATE challenge_model_rule_versions SET duration_days=31 WHERE rule_version=2",
    ],
    [
      "unexpected canonical model",
      false,
      // The database here stops at 0046, before the brand rename; match by the stable suffix.
      "UPDATE challenge_models SET model_number=24 WHERE model_code LIKE '%\\_ONE\\_STEP'",
    ],
  ] as const)("rejects %s without repairing catalog data", async (_label, upgraded, mutation) => {
    const db = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder: temporary,
    });
    try {
      if (upgraded) await applyMigrations({ database: db.client.db, migrationsFolder: preRename });
      await db.client.query(mutation, []);
      const before = await catalogState(db);
      const sql = await readFile(join(folder, "0047_unlimited_evaluation_duration.sql"), "utf8");
      await expect(withTransaction(db.client.pool, (tx) => tx.query(sql, []))).rejects.toThrow(
        /BR003_/,
      );
      expect(await catalogState(db)).toEqual(before);
    } finally {
      await db.close();
      await db.destroy();
    }
  });

  it("rolls back rules, phases, product links and journal after a post-write failure", async () => {
    const db = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder: temporary,
    });
    try {
      // Disposable database only: prove earlier writes occurred before rejecting the last write.
      await db.client.query(
        `CREATE FUNCTION br003_rc1_reject_product() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF NOT EXISTS(SELECT 1 FROM challenge_model_rule_versions WHERE rule_version=2 AND status='SUPERSEDED')
          OR NOT EXISTS(SELECT 1 FROM challenge_model_phase_rules p JOIN challenge_model_rule_versions v ON v.id=p.rule_version_id WHERE v.rule_version=3)
        THEN RAISE EXCEPTION 'TEST_DID_NOT_REACH_POST_WRITE_STATE'; END IF;
        RAISE EXCEPTION 'BR003_RC1_AFTER_CATALOG_WRITES'; END $$;
        CREATE TRIGGER br003_rc1_reject_product BEFORE UPDATE ON challenge_products FOR EACH ROW EXECUTE FUNCTION br003_rc1_reject_product()`,
        [],
      );
      const before = await catalogState(db);
      await expect(
        applyMigrations({ database: db.client.db, migrationsFolder: folder }),
      ).rejects.toMatchObject({ cause: { message: "BR003_RC1_AFTER_CATALOG_WRITES" } });
      expect(await catalogState(db)).toEqual(before);
    } finally {
      await db.close();
      await db.destroy();
    }
  });
});
