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
  plantExecutions,
  plantFundedAccount,
  plantTradingAccounts,
  plantUsers,
  queryBalanceFixture,
  seedWeeklyTradingFixture,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";

/**
 * PV-ROLLING-MODEL-002 Phase 2, design 8.2 file 2 (P1 to P7): the populated upgrade. A database is
 * built from the journal entries idx 0 to 60 (the 0000-0060 checkpoint, which already contains the
 * 0059 and 0060 placeholders), filled with old-model rows through the real triggers, and then
 * upgraded with the full folder. Every claim is relative to that checkpoint.
 *
 * The cases share one database and run in file order. P7 (replay) is declared before P6 (old
 * writers) because it compares against the BEFORE snapshots, which P6 deliberately changes.
 */

const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
const T0 = new Date("2026-11-02T00:00:00.000Z");
const NEW_TABLES = [
  "account_lifecycles",
  "account_lifecycle_accounts",
  "account_lifecycle_holds",
  "account_activity_events",
  "account_liquidation_intents",
  "account_liquidation_attempts",
  "evaluation_qualifications",
  "evaluation_qualification_reconciliations",
  "payout_settlement_evidence",
  "payout_proceed_authorizations",
  "account_lifecycle_adoptions",
];
const NEW_FUNCTIONS = [
  "guard_account_lifecycle_insert",
  "guard_account_lifecycle",
  "guard_account_lifecycle_account",
  "guard_account_lifecycle_hold_insert",
  "guard_account_lifecycle_hold",
  "guard_account_activity_event",
  "guard_account_liquidation_intent_insert",
  "guard_account_liquidation_intent",
  "guard_account_liquidation_attempt_insert",
  "guard_account_liquidation_attempt",
  "guard_evaluation_qualification_insert",
  "guard_evaluation_qualification_initial_status",
  "guard_evaluation_qualification_reconciliation_insert",
  "guard_payout_settlement_evidence_insert",
  "guard_payout_proceed_authorization_insert",
  "guard_account_lifecycle_adoption_insert",
];

type Row = Record<string, unknown>;
let db: IsolatedTestDatabase;
let checkpointFolder: string;
/** The chain through 0062: this file proves the 0061 and 0062 upgrade; 0063 is proven by rolling-billing-schema.integration.test.ts. */
let upgradeFolder: string;
const q = (text: string, params: readonly unknown[] = []) => db.client.query<Row>(text, params);
const sorted = (values: readonly string[]): string[] => [...values].sort();

/** The journal entries idx 0 to `lastIdx`: 60 is the 0061 checkpoint, 62 the chain this file upgrades to. */
async function createChainFolder(lastIdx: number, prefix: string): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), prefix));
  await mkdir(join(folder, "meta"));
  const journal = JSON.parse(
    await readFile(join(migrationsFolder, "meta/_journal.json"), "utf8"),
  ) as { entries: { idx: number; tag: string }[] };
  const entries = journal.entries.filter(({ idx }) => idx <= lastIdx);
  await writeFile(join(folder, "meta/_journal.json"), JSON.stringify({ ...journal, entries }));
  await Promise.all(
    entries.map(({ tag }) =>
      copyFile(join(migrationsFolder, `${tag}.sql`), join(folder, `${tag}.sql`)),
    ),
  );
  return folder;
}

beforeAll(async () => {
  checkpointFolder = await createChainFolder(60, "account-lifecycle-pre61-");
  upgradeFolder = await createChainFolder(62, "account-lifecycle-through62-");
  db = await createIsolatedTestDatabase({
    authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
    migrationsFolder: checkpointFolder,
  });
  await setDatabaseRiskClock(db, T0);
}, 60_000);
afterAll(async () => {
  if (db) {
    await db.close();
    await db.destroy();
  }
  await rm(checkpointFolder, { recursive: true, force: true });
  await rm(upgradeFolder, { recursive: true, force: true });
});

const publicTables = async (): Promise<string[]> =>
  (
    await q(
      `SELECT table_name FROM information_schema.tables
        WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`,
    )
  ).rows.map((row) => String(row["table_name"]));

/** Row count and order-independent digest of every listed table. */
async function dataSnapshot(tables: readonly string[]): Promise<Record<string, string>> {
  const snapshot: Record<string, string> = {};
  for (const table of tables) {
    const row = (
      await q(
        `SELECT count(*)::int AS n,
                md5(coalesce(string_agg(to_jsonb(t)::text, '' ORDER BY to_jsonb(t)::text), '')) AS h
           FROM public."${table}" t`,
      )
    ).rows[0] as Row;
    snapshot[table] = `${String(row["n"])}:${String(row["h"])}`;
  }
  return snapshot;
}

/** Definitions of every public object, keyed so that before and after can be compared. */
async function catalogSnapshot(): Promise<Record<string, string[]>> {
  const lines = async (sql: string): Promise<string[]> =>
    (await q(sql)).rows.map((row) => String(row["line"])).sort();
  const publicRelations = `c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'`;
  return {
    constraints: await lines(
      `SELECT c.relname || '|' || k.conname || '|' || pg_get_constraintdef(k.oid) AS line
         FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid
        WHERE ${publicRelations} AND k.contype IN ('c', 'u', 'f', 'p')`,
    ),
    triggers: await lines(
      `SELECT c.relname || '|' || pg_get_triggerdef(t.oid) AS line
         FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
        WHERE ${publicRelations} AND NOT t.tgisinternal`,
    ),
    indexes: await lines(
      "SELECT tablename || '|' || indexname || '|' || indexdef AS line FROM pg_indexes WHERE schemaname = 'public'",
    ),
    functions: await lines(
      `SELECT p.oid::regprocedure::text || '|' || pg_get_functiondef(p.oid) AS line
         FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prokind IN ('f', 'p')`,
    ),
    columns: await lines(
      `SELECT table_name || '|' || column_name || '|' || ordinal_position || '|' || data_type || '|' ||
              is_nullable || '|' || coalesce(column_default, '') AS line
         FROM information_schema.columns WHERE table_schema = 'public'`,
    ),
    tableAcl: await lines(
      `SELECT c.relname || '|' || coalesce(c.relacl::text, '') AS line FROM pg_class c WHERE ${publicRelations}`,
    ),
    functionAcl: await lines(
      `SELECT p.oid::regprocedure::text || '|' || coalesce(p.proacl::text, '') AS line
         FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prokind IN ('f', 'p')`,
    ),
  };
}

const historyRows = async (): Promise<Row[]> =>
  (await q("SELECT id, hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id")).rows;

describe("account lifecycle schema (migration 0061), populated upgrade from the 0000-0060 checkpoint", () => {
  let oldTables: string[];
  let beforeData: Record<string, string>;
  let beforeCatalog: Record<string, string[]>;
  let beforeHistory: Row[];
  let evalAccount: string;

  it("P1 builds the checkpoint: 61 history rows, 154 public tables, none of the new ones", async () => {
    beforeHistory = await historyRows();
    expect(beforeHistory).toHaveLength(61);
    oldTables = await publicTables();
    expect(oldTables).toHaveLength(154);
    for (const table of NEW_TABLES) expect(oldTables).not.toContain(table);
  });

  it("P2 seeds old-model data through the real triggers and records the BEFORE snapshots", async () => {
    const userId = randomUUID();
    const otherUser = randomUUID();
    await plantUsers(db.client, [{ id: userId }, { id: otherUser }], T0);
    evalAccount = randomUUID();
    const fundedAccount = randomUUID();
    await plantTradingAccounts(
      db.client,
      [
        { id: evalAccount, userId, purpose: "CHALLENGE" },
        { id: fundedAccount, userId, purpose: "FUNDED" },
        { id: randomUUID(), userId: otherUser, purpose: "COMPETITION" },
      ],
      T0,
    );
    const fundedId = await plantFundedAccount(db.client, { userId, size: "10000.00000000" }, T0);
    const challengeId = String(
      (
        await q("SELECT source_challenge_id::text AS id FROM funded_accounts WHERE id = $1", [
          fundedId,
        ])
      ).rows[0]?.["id"],
    );
    const phaseId = randomUUID();
    await q(
      `INSERT INTO challenge_phases(id,challenge_id,phase_number,rule_snapshot,profit_target_pct,status,created_at)
       VALUES($1,$2,1,'{"version":1}'::jsonb,'8.00000000','ACTIVE',$3)`,
      [phaseId, challengeId, T0],
    );
    await q(
      `INSERT INTO challenge_phase_attempts(id,challenge_phase_id,attempt_number,trading_account_id,
         public_account_id,base_public_number,status,created_at,version)
       VALUES($1,$2,1,$3,$4,915,'ACTIVE',$5,0)`,
      [randomUUID(), phaseId, evalAccount, `PA-${randomUUID().slice(0, 12)}`, T0],
    );
    await q(
      `INSERT INTO funded_account_instances(id,funded_account_id,trading_account_id,instance_number,status,started_at)
       VALUES($1,$2,$3,1,'ACTIVE',$4)`,
      [randomUUID(), fundedId, fundedAccount, T0],
    );
    await seedWeeklyTradingFixture(db, evalAccount, T0);
    await plantExecutions(db.client, [
      { accountId: evalAccount, symbol: "EURUSD", side: "BUY", volume: "1", executedAt: T0 },
      { accountId: fundedAccount, symbol: "GBPUSD", side: "SELL", volume: "2", executedAt: T0 },
    ]);
    const orderId = randomUUID();
    await q(
      `INSERT INTO orders(id,trading_account_id,client_command_id,order_type,side,symbol,requested_volume,
         requested_price,status,created_at,version)
       VALUES($1::uuid,$2,$1::text,'STOP','BUY','EURGBP',1,1.2,'PENDING',$3,0)`,
      [orderId, fundedAccount, T0],
    );
    await q(
      `INSERT INTO positions(id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,opened_at,status,version)
       VALUES($1,$2,'NAS100','BUY',1,1,100,$3,'OPEN',0)`,
      [randomUUID(), fundedAccount, T0],
    );
    const payoutId = randomUUID();
    await q(
      `INSERT INTO payout_requests(id,public_payout_id,idempotency_key,user_id,payout_type,funded_account_id,
         requested_gross_amount,eligible_gross_amount_snapshot,eligibility_snapshot,reserved_gross_amount,
         forfeited_amount,amount_currency,asset,network,wallet_address_encrypted,wallet_normalized_hash,
         status,requested_at,version)
       VALUES($1,$2,$3,$4,'FUNDED_UNIVERSAL',$5,'100.00000000','200.00000000','{"version":1}'::jsonb,
         '0.00000000','0.00000000','USD','BTC','mainnet','enc:wallet',$6,'REQUESTED',$7,0)`,
      [
        payoutId,
        `PAYOUT-${payoutId.slice(0, 8)}`,
        `payout-${payoutId}`,
        userId,
        fundedId,
        `wallet-${payoutId}`,
        T0,
      ],
    );
    const adminId = randomUUID();
    await q(
      `INSERT INTO admin_identities(id,email_normalized,email_original,display_name,role,status,created_at,updated_at)
       VALUES($1,$2,$2,'Upgrade reviewer','SUPER_ADMIN','ACTIVE',$3,$3)`,
      [adminId, `${adminId}@admin.test`, T0],
    );
    await q(
      `INSERT INTO admin_audit_events(id,surface,actor_id,actor_role,action,target_type,request_id,recorded_in_transaction)
       VALUES($1,'ADMIN',$2,'SUPER_ADMIN','UPGRADE_FIXTURE','payout',$3,true)`,
      [randomUUID(), adminId, `request-${randomUUID()}`],
    );
    beforeData = await dataSnapshot(oldTables);
    beforeCatalog = await catalogSnapshot();
    const populated = [
      "users",
      "trading_accounts",
      "trade_executions",
      "orders",
      "positions",
      "payout_requests",
      "weekly_subscriptions",
      "funded_accounts",
      "admin_audit_events",
    ];
    for (const table of populated) {
      expect(Number(String(beforeData[table]).split(":")[0]), `${table} rows`).toBeGreaterThan(0);
    }
  });

  it("P3 applies the chain through 0062 to the same database and leaves the first 61 history rows untouched", async () => {
    await applyMigrations({ database: db.client.db, migrationsFolder: upgradeFolder });
    const after = await historyRows();
    expect(after).toHaveLength(63);
    expect(after.slice(0, 61)).toEqual(beforeHistory);
  });

  it("P4 changes no existing object except the 0062 close-reason CHECK: the only new objects are the 11 tables, their constraints and indexes, 16 functions and 23 triggers", async () => {
    const after = await catalogSnapshot();
    const newTableSet = new Set(NEW_TABLES);
    const onNewTable = (line: string): boolean => newTableSet.has(line.split("|")[0] as string);
    for (const key of Object.keys(beforeCatalog)) {
      const before = (beforeCatalog[key] as string[]).map((line) =>
        // Migration 0062 (Phase 4) widens exactly this one CHECK; nothing else may differ.
        key === "constraints" &&
        line.startsWith("trade_executions|trade_executions_close_reason_check|")
          ? line.replace(
              "'FRIDAY_SESSION_CLOSE'::text]",
              "'FRIDAY_SESSION_CLOSE'::text, 'SUBSCRIPTION_EXPIRY'::text, 'EVALUATION_QUALIFICATION'::text, 'ACCOUNT_TERMINATION'::text]",
            )
          : line,
      );
      const now = after[key] as string[];
      if (key === "functions" || key === "functionAcl") {
        // Every pre-existing function keeps its exact definition and ACL.
        const names = new Set(before.map((line) => line.split("|")[0]));
        expect(
          now.filter((line) => names.has(line.split("|")[0])),
          key,
        ).toEqual(before);
      } else {
        expect(
          now.filter((line) => !onNewTable(line)),
          key,
        ).toEqual(before);
      }
    }
    const countNew = (key: string): number =>
      (after[key] as string[]).length - (beforeCatalog[key] as string[]).length;
    expect(await publicTables()).toEqual(sorted([...oldTables, ...NEW_TABLES]));
    expect(countNew("constraints")).toBe(124);
    expect(countNew("triggers")).toBe(23);
    expect(countNew("indexes")).toBe(32);
    expect(countNew("columns")).toBe(154);
    const newFunctions = (after["functions"] as string[])
      .map((line) => line.split("|")[0] as string)
      .filter(
        (name) =>
          !(beforeCatalog["functions"] as string[]).some((line) => line.startsWith(`${name}|`)),
      );
    expect(sorted(newFunctions)).toEqual(sorted(NEW_FUNCTIONS.map((name) => `${name}()`)));
  });

  it("P5 is inert: the new tables are empty, old rows keep their digests, and four old tables gained no column", async () => {
    for (const table of NEW_TABLES) {
      expect(
        Number((await q(`SELECT count(*)::int AS n FROM ${table}`)).rows[0]?.["n"]),
        table,
      ).toBe(0);
    }
    expect(await dataSnapshot(oldTables)).toEqual(beforeData);
    const after = await catalogSnapshot();
    for (const table of [
      "trading_accounts",
      "weekly_subscriptions",
      "funded_accounts",
      "payout_requests",
    ]) {
      const columns = (list: string[]) => list.filter((line) => line.startsWith(`${table}|`));
      expect(columns(after["columns"] as string[]), table).toEqual(
        columns(beforeCatalog["columns"] as string[]),
      );
    }
  });

  it("P7 replaying applyMigrations on the upgraded database is a no-op", async () => {
    const history = await historyRows();
    await applyMigrations({ database: db.client.db, migrationsFolder: upgradeFolder });
    expect(await historyRows()).toEqual(history);
    expect(history).toHaveLength(63);
    expect(await dataSnapshot(oldTables)).toEqual(beforeData);
    for (const table of NEW_TABLES) {
      expect(
        Number((await q(`SELECT count(*)::int AS n FROM ${table}`)).rows[0]?.["n"]),
        table,
      ).toBe(0);
    }
  });

  it("P6 old writers still work: a balance change, a new trading account and a new order", async () => {
    await queryBalanceFixture(
      db,
      evalAccount,
      "UPDATE trading_accounts SET balance = $2 WHERE id = $1",
      [evalAccount, "10100.00000000"],
    );
    expect(
      (
        await q("SELECT balance::text AS balance FROM trading_accounts WHERE id = $1", [
          evalAccount,
        ])
      ).rows[0]?.["balance"],
    ).toBe("10100.00000000");
    const userId = randomUUID();
    const accountId = randomUUID();
    await plantUsers(db.client, [{ id: userId }], T0);
    await plantTradingAccounts(db.client, [{ id: accountId, userId, purpose: "CHALLENGE" }], T0);
    const orderId = randomUUID();
    await q(
      `INSERT INTO orders(id,trading_account_id,client_command_id,order_type,side,symbol,requested_volume,status,created_at,version)
       VALUES($1::uuid,$2,$1::text,'MARKET','BUY','EURUSD',1,'ACCEPTED',$3,0)`,
      [orderId, accountId, T0],
    );
    for (const table of NEW_TABLES) {
      expect(
        Number((await q(`SELECT count(*)::int AS n FROM ${table}`)).rows[0]?.["n"]),
        table,
      ).toBe(0);
    }
  });
});
