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

/**
 * Migration 0059 (BR-D01; founder decisions D-01, D-56, D-62, D-65): rule version 4 for new sales,
 * the evidence trigger for max(closed balance, equity), and the snapshot switch for active
 * development accounts. History (daily rows, versions, balances) must stay untouched.
 */
const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
const NOW = new Date("2026-10-27T08:00:00.000Z");

const databases: IsolatedTestDatabase[] = [];
async function create(folder: string): Promise<IsolatedTestDatabase> {
  const database = await createIsolatedTestDatabase({
    authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
    migrationsFolder: folder,
  });
  databases.push(database);
  return database;
}

/** The chain as it stood before 0059 (journal entries 0000-0058). */
async function createCheckpointFolder(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "br-d01-pre59-"));
  await mkdir(join(folder, "meta"));
  const journal = JSON.parse(
    await readFile(join(migrationsFolder, "meta/_journal.json"), "utf8"),
  ) as { entries: { idx: number; tag: string }[] };
  const entries = journal.entries.filter(({ idx }) => idx < 59);
  await writeFile(join(folder, "meta/_journal.json"), JSON.stringify({ ...journal, entries }));
  await Promise.all(
    entries.map(({ tag }) =>
      copyFile(join(migrationsFolder, `${tag}.sql`), join(folder, `${tag}.sql`)),
    ),
  );
  return folder;
}

let checkpointFolder: string;
beforeAll(async () => {
  checkpointFolder = await createCheckpointFolder();
}, 30_000);
afterAll(async () => {
  for (const database of databases) {
    await database.close();
    await database.destroy();
  }
  await rm(checkpointFolder, { recursive: true, force: true });
}, 30_000);

type Purpose = "CHALLENGE" | "FUNDED" | "COMPETITION";
let displayNumber = 700000;
async function seedAccount(
  database: IsolatedTestDatabase,
  purpose: Purpose,
  status: string,
  snapshot: Record<string, unknown>,
): Promise<string> {
  const userId = randomUUID();
  const id = randomUUID();
  await database.client.query(
    `INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at)
     VALUES($1,$4,$2,$2,'ACTIVE',$3,$3)`,
    [userId, `${userId}@br-d01.test`, NOW, ++displayNumber],
  );
  await database.client.query(
    `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,
       equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,rule_snapshot,
       rule_snapshot_version,created_at,updated_at,activated_at)
     VALUES($1,$2,$3,$4,'USD',10000,10000,10000,0,0,0,$5,$6::jsonb,3,$7,$7,$7)`,
    [id, userId, `BRD01-${id}`, purpose, status, JSON.stringify(snapshot), NOW],
  );
  return id;
}

const CLOSED_SNAPSHOT = {
  dailyLossPercent: "2.00000000",
  overallLossPercent: "4.00000000",
  dailyReferenceMode: "EOD_CLOSED_BALANCE",
};

async function digest(database: IsolatedTestDatabase, sql: string): Promise<string> {
  return (
    await database.client.query<{ d: string }>(
      `SELECT md5(string_agg(t::text,'|' ORDER BY t::text)) AS d FROM (${sql}) t`,
      [],
    )
  ).rows[0]!.d;
}

describe("migration 0059 BR-D01 daily reference max(closed balance, equity)", () => {
  it("publishes rule version 4 for new sales and keeps version 3 and its phase rules as history", async () => {
    const database = await create(migrationsFolder);
    const rules = (
      await database.client.query<{
        rule_version: number;
        status: string;
        duration_days: number | null;
        daily: string;
        overall: string;
        consistency: string;
      }>(
        `SELECT rule_version,status,duration_days,daily_loss_percent::text AS daily,
                overall_loss_percent::text AS overall,consistency_percent::text AS consistency
           FROM challenge_model_rule_versions ORDER BY rule_version`,
        [],
      )
    ).rows;
    expect(rules.map((rule) => [rule["rule_version"], rule["status"]])).toEqual([
      [1, "SUPERSEDED"],
      [2, "SUPERSEDED"],
      [3, "SUPERSEDED"],
      [4, "ACTIVE"],
    ]);
    expect(rules[3]).toMatchObject({
      duration_days: null,
      daily: "2.00000000",
      overall: "4.00000000",
      consistency: "35.00000000",
    });
    const products = (
      await database.client.query(
        `SELECT p.product_version,v.rule_version,v.status,count(*)::int AS n
           FROM challenge_products p JOIN challenge_model_rule_versions v ON v.id=p.model_rule_version_id
          WHERE p.status='ACTIVE' AND p.billing_kind='WEEKLY' GROUP BY 1,2,3`,
        [],
      )
    ).rows;
    expect(products).toEqual([{ product_version: 4, rule_version: 4, status: "ACTIVE", n: 5 }]);
    const phases = (
      await database.client.query(
        `SELECT v.rule_version,count(*)::int AS n,
                bool_and(p.profit_target_percent=12 AND p.minimum_trading_days=0
                  AND p.required_profitable_days=0 AND p.required_green_days=0
                  AND p.required_profitable_weeks=0) AS defaults
           FROM challenge_model_phase_rules p JOIN challenge_model_rule_versions v ON v.id=p.rule_version_id
          GROUP BY 1 ORDER BY 1`,
        [],
      )
    ).rows;
    expect(phases).toEqual([
      { rule_version: 1, n: 1, defaults: true },
      { rule_version: 2, n: 1, defaults: true },
      { rule_version: 3, n: 1, defaults: true },
      { rule_version: 4, n: 1, defaults: true },
    ]);
  }, 60_000);

  it("switches only non-terminal evaluation snapshots and leaves history, versions and rows untouched", async () => {
    const database = await create(checkpointFolder);
    const active = await seedAccount(database, "CHALLENGE", "ACTIVE", CLOSED_SNAPSHOT);
    const locked = await seedAccount(database, "CHALLENGE", "LOCKED", CLOSED_SNAPSHOT);
    const processing = await seedAccount(
      database,
      "CHALLENGE",
      "BREACH_PROCESSING",
      CLOSED_SNAPSHOT,
    );
    const pending = await seedAccount(database, "CHALLENGE", "PENDING", CLOSED_SNAPSHOT);
    const legacyNoMode = await seedAccount(database, "CHALLENGE", "ACTIVE", {
      dailyLossPercent: "2.00000000",
      overallLossPercent: "4.00000000",
    });
    const failed = await seedAccount(database, "CHALLENGE", "FAILED", CLOSED_SNAPSHOT);
    const closed = await seedAccount(database, "CHALLENGE", "CLOSED", CLOSED_SNAPSHOT);
    const funded = await seedAccount(database, "FUNDED", "ACTIVE", {
      overallLossPercent: "2.00000000",
    });
    const competition = await seedAccount(database, "COMPETITION", "ACTIVE", {
      schema: "PROP_VENTURAS_COMPETITION_RULES",
    });
    // Today's daily row and trailing state for an active account: must not be rewritten (D-56).
    await database.client.query(
      `INSERT INTO daily_risk_states(id,trading_account_id,broker_trading_day,reference_balance,
         reference_equity,daily_reference,daily_floor,reference_source,captured_at,rule_snapshot_version)
       VALUES($1,$2,'2026-10-27',10000,11000,10000,9800,'EOD_MAX',$3,3)`,
      [randomUUID(), active, NOW],
    );
    await database.client.query(
      `INSERT INTO drawdown_states(trading_account_id,drawdown_type,highest_balance,reference_balance,
         current_floor,rule_percent,updated_at,version)
       VALUES($1,'TRAILING_BALANCE',10000,NULL,9600,4,$2,0)`,
      [active, NOW],
    );
    const dailyBefore = await digest(database, "SELECT * FROM daily_risk_states");
    const drawdownBefore = await digest(database, "SELECT * FROM drawdown_states");
    const untouchedBefore = await digest(
      database,
      `SELECT id,balance,equity_snapshot,status,version,rule_snapshot,rule_snapshot_version,updated_at
         FROM trading_accounts WHERE id = ANY(ARRAY['${failed}','${closed}','${funded}','${competition}']::uuid[])`,
    );
    const versionsBefore = await digest(
      database,
      "SELECT id,version,balance,rule_snapshot_version FROM trading_accounts",
    );

    await applyMigrations({ database: database.client.db, migrationsFolder });

    const modes = new Map(
      (
        await database.client.query<{ id: string; mode: string | null }>(
          "SELECT id,rule_snapshot->>'dailyReferenceMode' AS mode FROM trading_accounts",
          [],
        )
      ).rows.map((row) => [row.id, row.mode]),
    );
    for (const id of [active, locked, processing, pending, legacyNoMode])
      expect(modes.get(id)).toBe("EOD_MAX_BALANCE_EQUITY");
    for (const id of [failed, closed]) expect(modes.get(id)).toBe("EOD_CLOSED_BALANCE");
    expect(modes.get(funded)).toBeNull();
    expect(modes.get(competition)).toBeNull();
    // The rest of every switched snapshot is preserved.
    expect(
      (
        await database.client.query("SELECT rule_snapshot FROM trading_accounts WHERE id=$1", [
          active,
        ])
      ).rows[0],
    ).toEqual({
      rule_snapshot: { ...CLOSED_SNAPSHOT, dailyReferenceMode: "EOD_MAX_BALANCE_EQUITY" },
    });
    // No history rewrite, no version bump, no balance change.
    expect(await digest(database, "SELECT * FROM daily_risk_states")).toBe(dailyBefore);
    expect(await digest(database, "SELECT * FROM drawdown_states")).toBe(drawdownBefore);
    expect(
      await digest(
        database,
        `SELECT id,balance,equity_snapshot,status,version,rule_snapshot,rule_snapshot_version,updated_at
           FROM trading_accounts WHERE id = ANY(ARRAY['${failed}','${closed}','${funded}','${competition}']::uuid[])`,
      ),
    ).toBe(untouchedBefore);
    expect(
      await digest(
        database,
        "SELECT id,version,balance,rule_snapshot_version FROM trading_accounts",
      ),
    ).toBe(versionsBefore);
    // The evidence guard is still enabled (no trigger was disabled).
    expect(
      (
        await database.client.query(
          "SELECT tgenabled FROM pg_trigger WHERE tgname='daily_risk_evidence_guard'",
          [],
        )
      ).rows,
    ).toEqual([{ tgenabled: "O" }]);
  }, 90_000);

  it("replaying the migration statements is a no-op on the final state", async () => {
    const database = await create(migrationsFolder);
    const account = await seedAccount(database, "CHALLENGE", "ACTIVE", {
      ...CLOSED_SNAPSHOT,
      dailyReferenceMode: "EOD_MAX_BALANCE_EQUITY",
    });
    const rulesBefore = await digest(
      database,
      "SELECT id,rule_version,status FROM challenge_model_rule_versions",
    );
    const productsBefore = await digest(
      database,
      "SELECT id,product_version,model_rule_version_id FROM challenge_products",
    );
    const statements = (
      await readFile(join(migrationsFolder, "0059_daily_reference_max_balance_equity.sql"), "utf8")
    )
      .split("--> statement-breakpoint")
      .map((statement) => statement.trim())
      .filter((statement) => statement.length > 0);
    await withTransaction(database.client.pool, async (tx) => {
      for (const statement of statements) await tx.query(statement, []);
    });
    expect(
      await digest(database, "SELECT id,rule_version,status FROM challenge_model_rule_versions"),
    ).toBe(rulesBefore);
    expect(
      await digest(
        database,
        "SELECT id,product_version,model_rule_version_id FROM challenge_products",
      ),
    ).toBe(productsBefore);
    expect(
      (
        await database.client.query(
          "SELECT rule_snapshot->>'dailyReferenceMode' AS mode FROM trading_accounts WHERE id=$1",
          [account],
        )
      ).rows,
    ).toEqual([{ mode: "EOD_MAX_BALANCE_EQUITY" }]);
  }, 60_000);

  it("fails closed and applies nothing when the predecessor rule is not the approved version 3", async () => {
    const database = await create(checkpointFolder);
    const account = await seedAccount(database, "CHALLENGE", "ACTIVE", CLOSED_SNAPSHOT);
    await database.client.query(
      "UPDATE challenge_model_rule_versions SET consistency_percent=20 WHERE status='ACTIVE'",
      [],
    );
    await expect(
      applyMigrations({ database: database.client.db, migrationsFolder }),
    ).rejects.toThrow();
    expect(
      (
        await database.client.query(
          "SELECT rule_version,status FROM challenge_model_rule_versions WHERE status='ACTIVE'",
          [],
        )
      ).rows,
    ).toEqual([{ rule_version: 3, status: "ACTIVE" }]);
    expect(
      (
        await database.client.query(
          "SELECT rule_snapshot->>'dailyReferenceMode' AS mode FROM trading_accounts WHERE id=$1",
          [account],
        )
      ).rows,
    ).toEqual([{ mode: "EOD_CLOSED_BALANCE" }]);
    expect(
      (
        await database.client.query(
          "SELECT pg_get_functiondef('public.guard_daily_risk_evidence()'::regprocedure) LIKE '%EOD_MAX_BALANCE_EQUITY%' AS migrated",
          [],
        )
      ).rows,
    ).toEqual([{ migrated: false }]);
  }, 60_000);
});
