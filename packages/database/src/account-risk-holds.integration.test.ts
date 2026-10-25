import { createHash, randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyMigrations } from "./migrations/migrate.js";
import {
  assertExposureEntitlement,
  TradingEntitlementError,
} from "./operations/market-session-authority.js";
import {
  AccountRiskHoldError,
  assertAccountRiskSettled,
  assertNoPendingAccountRiskHold,
  insertAccountRiskHold,
  lockAccountsAndAssertRiskSettled,
} from "./operations/account-risk-holds.js";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";
import { withTransaction } from "./transactions/index.js";

const folder = fileURLToPath(new URL("./migrations", import.meta.url));

function sqlError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function insertAccount(database: IsolatedTestDatabase, status = "ACTIVE") {
  const userId = randomUUID();
  const accountId = randomUUID();
  await database.client.query(
    `INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at)
     VALUES($1,$2,$3,$3,'ACTIVE',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)`,
    [userId, String(700000 + Math.floor(Math.random() * 200000)), `${userId}@hold.test`],
  );
  await database.client.query(
    `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,
       balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,status,rule_snapshot,
       rule_snapshot_version,created_at,updated_at)
     VALUES($1,$2,$3,'FUNDED','USD',10000,10000,10000,0,0,$4,'{"version":1}'::jsonb,1,
       CURRENT_TIMESTAMP - interval '1 day',CURRENT_TIMESTAMP - interval '1 day')`,
    [accountId, userId, `RH${accountId.slice(0, 8)}`, status],
  );
  return accountId;
}

async function insertPosition(
  database: IsolatedTestDatabase,
  accountId: string,
  closedSecondsAgo: number | null,
) {
  await database.client.query(
    `INSERT INTO positions(id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,
       opened_at,closed_at,status,version)
     VALUES($1,$2,'EURUSD','BUY',1,$3,1.1,CURRENT_TIMESTAMP - interval '1 hour',
       CASE WHEN $4::integer IS NULL THEN NULL ELSE clock_timestamp() - make_interval(secs => $4::integer) END,
       $5,0)`,
    [
      randomUUID(),
      accountId,
      closedSecondsAgo === null ? 1 : 0,
      closedSecondsAgo,
      closedSecondsAgo === null ? "OPEN" : "CLOSED",
    ],
  );
}

async function openEpoch(database: IsolatedTestDatabase, throughSecondsAgo = 0) {
  const id = randomUUID();
  await database.client.query(
    `INSERT INTO engine_risk_continuity_epochs
       (id,engine_instance_id,status,predecessor_state,opened_at,evidence_complete_through,
        checkpointed_at,bootstrap_held_account_count)
     VALUES($1,'engine-test','OPEN','NONE_BOOTSTRAP',
            clock_timestamp() - make_interval(secs => $2::integer + 3600),
            clock_timestamp() - make_interval(secs => $2::integer),clock_timestamp(),0)`,
    [id, throughSecondsAgo],
  );
  return id;
}

function supersededHold(accountId: string, evidence: Record<string, unknown> = { key: "v1" }) {
  return {
    id: randomUUID(),
    tradingAccountId: accountId,
    holdKind: "EPOCH_SUPERSEDED_BREACH" as const,
    sourceKey: `${accountId}:7`,
    continuityEpochId: null,
    affectedFrom: new Date(Date.now() - 1000),
    affectedUntil: null,
    evidence,
    createdAt: new Date(),
  };
}

describe("migration 0048 account risk holds and Engine continuity epochs", () => {
  let database: IsolatedTestDatabase;

  beforeAll(async () => {
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder: folder,
    });
  }, 30_000);
  beforeEach(async () => resetDatabaseTables(database));
  afterAll(async () => {
    await database?.close();
    await database?.destroy();
  });

  it("applies cleanly from an empty database as the 49th standard migration", async () => {
    const history = await database.client.query(
      "SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations",
      [],
    );
    expect(history.rows).toEqual([{ n: 52 }]);
    const objects = await database.client.query<{ name: string }>(
      `SELECT indexname AS name FROM pg_indexes
        WHERE tablename IN ('account_risk_holds','engine_risk_continuity_epochs')
       UNION ALL SELECT tgname FROM pg_trigger
        WHERE tgrelid IN ('account_risk_holds'::regclass,'engine_risk_continuity_epochs'::regclass)
          AND NOT tgisinternal
       ORDER BY 1`,
      [],
    );
    expect(objects.rows.map((row) => row.name)).toEqual([
      "account_risk_holds_account_history_idx",
      "account_risk_holds_guard",
      "account_risk_holds_insert_guard",
      "account_risk_holds_pending_account_idx",
      "account_risk_holds_pending_queue_idx",
      "account_risk_holds_pkey",
      "account_risk_holds_resolution_key_unique",
      "account_risk_holds_source_unique",
      "engine_risk_continuity_epochs_guard",
      "engine_risk_continuity_epochs_insert_guard",
      "engine_risk_continuity_epochs_opened_idx",
      "engine_risk_continuity_epochs_pkey",
      "engine_risk_continuity_epochs_predecessor_unique",
      "engine_risk_continuity_epochs_single_open",
    ]);
  });

  it("captures a hold once, content-addressed, and never replaces its original evidence", async () => {
    const accountId = await insertAccount(database);
    const first = supersededHold(accountId, { quote: "1.2345", nested: { b: 2, a: 1 } });
    const created = await withTransaction(database.client.pool, (tx) =>
      insertAccountRiskHold(tx, first),
    );
    const replay = await withTransaction(database.client.pool, (tx) =>
      insertAccountRiskHold(tx, { ...first, id: randomUUID(), evidence: { forged: true } }),
    );
    expect(created).toEqual({ holdId: first.id, created: true });
    expect(replay).toEqual({ holdId: first.id, created: false });
    const stored = await database.client.query<{
      evidence: unknown;
      evidence_sha256: string;
      evidence_text: string;
      status: string;
      account_version_at_hold: string;
    }>(
      `SELECT evidence,evidence::text AS evidence_text,evidence_sha256,status,
              account_version_at_hold::text FROM account_risk_holds`,
      [],
    );
    expect(stored.rows).toHaveLength(1);
    expect(stored.rows[0]?.evidence).toEqual({ quote: "1.2345", nested: { b: 2, a: 1 } });
    expect(stored.rows[0]?.evidence_sha256).toBe(
      createHash("sha256").update(stored.rows[0]!.evidence_text).digest("hex"),
    );
    expect(stored.rows[0]?.status).toBe("PENDING_RECONCILIATION");
    expect(stored.rows[0]?.account_version_at_hold).toBe("0");
  });

  it("keeps evidence immutable, forbids deletion and makes a resolved hold final", async () => {
    const accountId = await insertAccount(database);
    const hold = supersededHold(accountId);
    await withTransaction(database.client.pool, (tx) => insertAccountRiskHold(tx, hold));
    await expect(
      database.client.query(
        `UPDATE account_risk_holds SET evidence='{"key":"forged"}'::jsonb,
           evidence_sha256=encode(sha256(convert_to('{"key": "forged"}','UTF8')),'hex'),
           version=version+1 WHERE id=$1`,
        [hold.id],
      ),
    ).rejects.toThrow(/ACCOUNT_RISK_HOLD_IMMUTABLE/);
    await expect(
      database.client.query("DELETE FROM account_risk_holds WHERE id=$1", [hold.id]),
    ).rejects.toThrow(/never deleted/);
    await expect(
      database.client.query("UPDATE account_risk_holds SET reconciliation_attempts=1 WHERE id=$1", [
        hold.id,
      ]),
    ).rejects.toThrow(/version must advance/);
    // Captured breach evidence can only be dismissed as defective, never waived.
    await expect(
      database.client.query(
        `UPDATE account_risk_holds SET status='RESOLVED_NO_CLAIM',resolution_kind='ADMIN_NO_CLAIM',
           resolution_category='NO_THRESHOLD_CROSSING_PROVEN',
           resolution_reason='External data shows the floor was never crossed',
           resolution_evidence='{"ref":"x"}'::jsonb,
           resolution_evidence_sha256=encode(sha256(convert_to('{"ref": "x"}','UTF8')),'hex'),
           resolved_by_admin_id=$2,resolution_idempotency_key='k1',resolved_at=now(),
           version=version+1 WHERE id=$1`,
        [hold.id, randomUUID()],
      ),
    ).rejects.toThrow(/account_risk_holds_resolution_check/);
    // A claim must reference this account's uncorrected breach.
    await expect(
      database.client.query(
        `UPDATE account_risk_holds SET status='RESOLVED_CLAIMED',resolution_kind='AUTOMATIC_LATE_CLAIM',
           risk_breach_id=NULL,resolved_at=now(),version=version+1 WHERE id=$1`,
        [hold.id],
      ),
    ).rejects.toThrow(/ACCOUNT_RISK_HOLD_BREACH_MISMATCH/);
    const breachId = randomUUID();
    await database.client.query(
      `INSERT INTO risk_breaches(id,trading_account_id,lifecycle_version,breach_key,profile_type,
         rule_type,observed_balance,observed_equity,evidence,status,detected_at,created_at)
       VALUES($1,$2,1,$3,'FUNDED','FUNDED_STATIC_MAX_LOSS',10000,9700,'{}'::jsonb,'PROCESSING',now(),now())`,
      [breachId, accountId, `${accountId}:FUNDED_TERMINAL_RISK`],
    );
    await database.client.query(
      `UPDATE account_risk_holds SET status='RESOLVED_CLAIMED',resolution_kind='AUTOMATIC_EXISTING_BREACH',
         risk_breach_id=$2,resolved_at=now(),version=version+1 WHERE id=$1`,
      [hold.id, breachId],
    );
    await expect(
      database.client.query(
        "UPDATE account_risk_holds SET last_reconciliation_code='X',version=version+1 WHERE id=$1",
        [hold.id],
      ),
    ).rejects.toThrow(/ACCOUNT_RISK_HOLD_FINAL/);
    await expect(
      database.client.query(
        `INSERT INTO account_risk_holds(id,trading_account_id,hold_kind,source_scope,source_key,
           account_version_at_hold,account_status_at_hold,affected_from,evidence,evidence_sha256,
           status,created_at)
         VALUES($1,$2,'EPOCH_SUPERSEDED_BREACH','ENGINE_RISK_OBLIGATION','pre-resolved',0,'ACTIVE',
           now(),'{}'::jsonb,encode(sha256(convert_to('{}','UTF8')),'hex'),'RESOLVED_NO_CLAIM',now())`,
        [randomUUID(), accountId],
      ),
    ).rejects.toThrow(/ACCOUNT_RISK_HOLD_INSERT/);
  });

  it("allows one open epoch, keeps proof monotonic and makes ended epochs final", async () => {
    const epochId = await openEpoch(database, 10);
    await expect(openEpoch(database)).rejects.toThrow(/engine_risk_continuity_epochs_single_open/);
    await database.client.query(
      `UPDATE engine_risk_continuity_epochs SET evidence_complete_through=clock_timestamp(),
         checkpointed_at=clock_timestamp(),version=version+1 WHERE id=$1`,
      [epochId],
    );
    await expect(
      database.client.query(
        `UPDATE engine_risk_continuity_epochs
            SET evidence_complete_through=evidence_complete_through - interval '1 second',
                version=version+1 WHERE id=$1`,
        [epochId],
      ),
    ).rejects.toThrow(/ENGINE_RISK_CONTINUITY_REGRESSION/);
    // A clean close requires a recorded proof; reaching STOPPED alone is not one.
    await expect(
      database.client.query(
        `UPDATE engine_risk_continuity_epochs SET status='CLOSED_CLEAN',closed_at=clock_timestamp(),
           version=version+1 WHERE id=$1`,
        [epochId],
      ),
    ).rejects.toThrow(/engine_risk_continuity_epochs_lifecycle_check/);
    await database.client.query(
      `UPDATE engine_risk_continuity_epochs SET status='CLOSED_CLEAN',closed_at=clock_timestamp(),
         clean_close_proof='{"unpersisted":0}'::jsonb,version=version+1 WHERE id=$1`,
      [epochId],
    );
    await expect(
      database.client.query(
        `UPDATE engine_risk_continuity_epochs SET checkpointed_at=clock_timestamp(),
           version=version+1 WHERE id=$1`,
        [epochId],
      ),
    ).rejects.toThrow(/ENGINE_RISK_CONTINUITY_FINAL/);
    await expect(
      database.client.query("DELETE FROM engine_risk_continuity_epochs WHERE id=$1", [epochId]),
    ).rejects.toThrow(/never deleted/);
  });

  it("refuses favorable transitions under a pending hold and under unproven recent exposure", async () => {
    const held = await insertAccount(database);
    const recent = await insertAccount(database);
    const settled = await insertAccount(database);
    const open = await insertAccount(database);
    await withTransaction(database.client.pool, (tx) =>
      insertAccountRiskHold(tx, supersededHold(held)),
    );
    await insertPosition(database, recent, 5);
    await insertPosition(database, settled, 600);
    await insertPosition(database, open, null);
    const check = (accountId: string, full: boolean) =>
      withTransaction(database.client.pool, async (tx) => {
        await tx.query("SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE", [accountId]);
        if (full) await assertAccountRiskSettled(tx, accountId);
        else await assertNoPendingAccountRiskHold(tx, accountId);
      }).then(
        () => "OK",
        (error: unknown) => (error instanceof AccountRiskHoldError ? error.code : sqlError(error)),
      );
    // Without any Engine epoch nothing is in flight: only the durable hold refuses.
    expect(await check(held, false)).toBe("ACCOUNT_RISK_HOLD_PENDING");
    expect(await check(recent, true)).toBe("OK");
    await openEpoch(database, 1);
    expect(await check(held, true)).toBe("ACCOUNT_RISK_HOLD_PENDING");
    expect(await check(recent, true)).toBe("ACCOUNT_RISK_CONTINUITY_UNPROVEN");
    expect(await check(open, true)).toBe("ACCOUNT_RISK_CONTINUITY_UNPROVEN");
    expect(await check(open, false)).toBe("OK");
    expect(await check(settled, true)).toBe("OK");
    await expect(
      withTransaction(database.client.pool, (tx) =>
        lockAccountsAndAssertRiskSettled(tx, [settled, held]),
      ),
    ).rejects.toMatchObject({ code: "ACCOUNT_RISK_HOLD_PENDING", tradingAccountId: held });
  });

  it("refuses new exposure through the canonical entitlement gate under a pending hold", async () => {
    const accountId = await insertAccount(database);
    await withTransaction(database.client.pool, (tx) =>
      insertAccountRiskHold(tx, supersededHold(accountId)),
    );
    const refusal = await withTransaction(database.client.pool, (tx) =>
      assertExposureEntitlement(tx, accountId, "EURUSD"),
    ).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(TradingEntitlementError);
    expect(refusal).toMatchObject({ code: "ACCOUNT_RISK_HOLD_PENDING" });
  });

  it("serializes a hold insertion against a concurrent favorable transaction in both orders", async () => {
    const accountId = await insertAccount(database);
    // Benefit first: the hold waits for the account lock and commits after the benefit.
    const benefit = await database.client.pool.connect();
    const order: string[] = [];
    try {
      await benefit.query("BEGIN");
      await benefit.query("SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE", [accountId]);
      await assertAccountRiskSettled(benefit, accountId);
      const hold = withTransaction(database.client.pool, (tx) =>
        insertAccountRiskHold(tx, supersededHold(accountId)),
      ).then(() => order.push("HOLD"));
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(order).toEqual([]);
      await benefit.query(
        "UPDATE trading_accounts SET version=version+1,updated_at=now() WHERE id=$1",
        [accountId],
      );
      await benefit.query("COMMIT");
      order.push("BENEFIT");
      await hold;
    } finally {
      benefit.release();
    }
    expect(order).toEqual(["BENEFIT", "HOLD"]);
    // Hold first: the benefit waits, then observes the committed hold and refuses.
    const second = await insertAccount(database);
    const holder = await database.client.pool.connect();
    try {
      await holder.query("BEGIN");
      await insertAccountRiskHold(holder, supersededHold(second));
      const refused = withTransaction(database.client.pool, async (tx) => {
        await tx.query("SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE", [second]);
        await assertAccountRiskSettled(tx, second);
      });
      await new Promise((resolve) => setTimeout(resolve, 200));
      await holder.query("COMMIT");
      await expect(refused).rejects.toMatchObject({ code: "ACCOUNT_RISK_HOLD_PENDING" });
    } finally {
      holder.release();
    }
  });
});

describe("migration 0048 forward upgrade from populated 0047", () => {
  let temporary: string;
  let historical: string;
  let database: IsolatedTestDatabase;

  beforeAll(async () => {
    temporary = await mkdtemp(join(tmpdir(), "prop-venturas-0048-"));
    historical = join(temporary, "migrations");
    await mkdir(join(historical, "meta"), { recursive: true });
    const journal = JSON.parse(await readFile(join(folder, "meta/_journal.json"), "utf8")) as {
      entries: { idx: number; tag: string }[];
    };
    journal.entries = journal.entries.filter((entry) => entry.idx < 48);
    for (const entry of journal.entries)
      await copyFile(join(folder, entry.tag + ".sql"), join(historical, entry.tag + ".sql"));
    await writeFile(join(historical, "meta/_journal.json"), JSON.stringify(journal));
  });
  afterEach(async () => {
    await database?.close();
    await database?.destroy();
  });
  afterAll(async () => {
    if (temporary) await rm(temporary, { recursive: true, force: true });
  });

  async function fingerprint() {
    const rows = await database.client.query<{ name: string; digest: string }>(
      `SELECT 'trading_accounts' AS name, md5(string_agg(to_jsonb(t)::text, '|' ORDER BY id)) AS digest FROM trading_accounts t
       UNION ALL SELECT 'positions', md5(string_agg(to_jsonb(p)::text, '|' ORDER BY id)) FROM positions p
       UNION ALL SELECT 'idempotency_records', md5(string_agg(to_jsonb(i)::text, '|' ORDER BY scope,idempotency_key)) FROM idempotency_records i
       UNION ALL SELECT 'risk_breaches', md5(coalesce(string_agg(to_jsonb(b)::text, '|' ORDER BY id),'')) FROM risk_breaches b
       ORDER BY name`,
      [],
    );
    return rows.rows;
  }

  it("adds only empty tables and preserves every pre-existing financial and evidence row", async () => {
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder: historical,
    });
    const accountId = await insertAccount(database);
    await insertPosition(database, accountId, null);
    await insertPosition(database, accountId, 30);
    // Phase 1 epoch-superseded evidence written before 0048 existed.
    await database.client.query(
      `INSERT INTO idempotency_records(scope,idempotency_key,actor_type,actor_id,request_fingerprint,
         status,response_snapshot,created_at,updated_at,expires_at)
       VALUES('ENGINE_RISK_OBLIGATION',$1,'SYSTEM',$2,'f','FAILED_FINAL','{"accountId":"x"}'::jsonb,now(),now(),NULL)`,
      [`${accountId}:0`, accountId],
    );
    expect(
      (await database.client.query("SELECT to_regclass('account_risk_holds') AS t", [])).rows,
    ).toEqual([{ t: null }]);
    const before = await fingerprint();
    await applyMigrations({ database: database.client.db, migrationsFolder: folder });
    expect(await fingerprint()).toEqual(before);
    const counts = await database.client.query(
      `SELECT (SELECT count(*)::int FROM account_risk_holds) AS holds,
              (SELECT count(*)::int FROM engine_risk_continuity_epochs) AS epochs,
              (SELECT count(*)::int FROM drizzle.__drizzle_migrations) AS history`,
      [],
    );
    expect(counts.rows).toEqual([{ holds: 0, epochs: 0, history: 52 }]);
    // Replaying the runner is a no-op.
    await applyMigrations({ database: database.client.db, migrationsFolder: folder });
    expect(await fingerprint()).toEqual(before);
  }, 30_000);

  it("rolls back completely when the upgrade is interrupted inside its transaction", async () => {
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder: historical,
    });
    const broken = join(temporary, "broken");
    await mkdir(join(broken, "meta"), { recursive: true });
    const journal = JSON.parse(await readFile(join(folder, "meta/_journal.json"), "utf8")) as {
      entries: { idx: number; tag: string }[];
    };
    for (const entry of journal.entries)
      await copyFile(join(folder, entry.tag + ".sql"), join(broken, entry.tag + ".sql"));
    // Fail after both tables were created, mid-migration.
    const sql = await readFile(join(folder, "0048_account_risk_holds.sql"), "utf8");
    await writeFile(
      join(broken, "0048_account_risk_holds.sql"),
      sql.replace(
        "-- Every favorable writer probes",
        "SELECT 1/0;\n--> statement-breakpoint\n-- Every favorable writer probes",
      ),
    );
    await writeFile(join(broken, "meta/_journal.json"), JSON.stringify(journal));
    await expect(
      applyMigrations({ database: database.client.db, migrationsFolder: broken }),
    ).rejects.toThrow();
    const state = await database.client.query(
      `SELECT to_regclass('account_risk_holds') AS holds,
              to_regclass('engine_risk_continuity_epochs') AS epochs,
              (SELECT count(*)::int FROM drizzle.__drizzle_migrations) AS history`,
      [],
    );
    expect(state.rows).toEqual([{ holds: null, epochs: null, history: 48 }]);
    await applyMigrations({ database: database.client.db, migrationsFolder: folder });
    expect(
      (
        await database.client.query(
          "SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations",
          [],
        )
      ).rows,
    ).toEqual([{ n: 52 }]);
  }, 30_000);
});
