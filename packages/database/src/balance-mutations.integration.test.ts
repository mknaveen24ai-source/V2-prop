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
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";
import { withTransaction, type DatabaseTransaction } from "./transactions/index.js";

const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
const NOW = new Date("2026-10-12T08:00:00Z");
const USER = randomUUID();

async function insertUser(database: IsolatedTestDatabase) {
  await database.client.query(
    "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,353535,'balance@test.example','balance@test.example','ACTIVE',$2,$2)",
    [USER, NOW],
  );
}

async function insertAccount(executor: Pick<DatabaseTransaction, "query">, purpose = "CHALLENGE") {
  const id = randomUUID();
  await executor.query(
    `INSERT INTO trading_accounts
    (id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,
     floating_pnl_snapshot,realized_pnl_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at)
    VALUES($1::uuid,$2,$1::uuid::text,$3,'USD',5000,5000,5000,0,0,'ACTIVE','{"originalRules":true}',1,$4,$4)`,
    [id, USER, purpose, NOW],
  );
  return id;
}

describe("transactionally enforced closed-balance evidence", () => {
  let database: IsolatedTestDatabase;
  beforeAll(async () => {
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
    await insertUser(database);
  }, 30_000);
  afterAll(async () => {
    if (database !== undefined) {
      await database.close();
      await database.destroy();
    }
  });

  async function state(account: string) {
    const result = await database.client.query(
      "SELECT balance::text,balance_version::text,balance_history_status,public.trading_balance_history_complete(id) AS complete FROM trading_accounts WHERE id=$1",
      [account],
    );
    return result.rows[0];
  }
  async function entries(account: string) {
    return (
      await database.client.query(
        "SELECT balance_version::text,source_type,source_event_id,before_balance::text,delta::text,after_balance::text,history_status FROM balance_mutations WHERE trading_account_id=$1 ORDER BY balance_version",
        [account],
      )
    ).rows;
  }
  async function change(
    tx: DatabaseTransaction,
    account: string,
    after: string,
    event = randomUUID(),
  ) {
    await setBalanceMutationSource(tx, {
      tradingAccountId: account,
      sourceType: "ADMIN_BALANCE_ADJUSTMENT",
      sourceEventId: event,
    });
    await tx.query("UPDATE trading_accounts SET balance=$2 WHERE id=$1", [account, after]);
  }

  it.each(["CHALLENGE", "FUNDED", "COMPETITION"])(
    "creates a truthful version-zero %s anchor",
    async (purpose) => {
      const account = await insertAccount(database.client, purpose);
      expect(await state(account)).toEqual({
        balance: "5000.00000000",
        balance_version: "0",
        balance_history_status: "ANCHORED",
        complete: true,
      });
      expect(await entries(account)).toEqual([
        {
          balance_version: "0",
          source_type: "INITIAL_ACCOUNT",
          source_event_id: account,
          before_balance: "0.00000000",
          delta: "5000.00000000",
          after_balance: "5000.00000000",
          history_status: "ANCHORED",
        },
      ]);
    },
  );
  it("captures two intermediate transitions independently, including a return to the original balance", async () => {
    const account = await insertAccount(database.client);
    await withTransaction(database.client.pool, async (tx) => {
      await change(tx, account, "5010.00000001");
      await change(tx, account, "5000");
    });
    expect(await state(account)).toMatchObject({
      balance: "5000.00000000",
      balance_version: "2",
      complete: true,
    });
    expect((await entries(account)).slice(1)).toMatchObject([
      {
        balance_version: "1",
        before_balance: "5000.00000000",
        delta: "10.00000001",
        after_balance: "5010.00000001",
      },
      {
        balance_version: "2",
        before_balance: "5010.00000001",
        delta: "-10.00000001",
        after_balance: "5000.00000000",
      },
    ]);
  });
  it("rolls back the first transition when the second lacks evidence", async () => {
    const account = await insertAccount(database.client);
    await expect(
      withTransaction(database.client.pool, async (tx) => {
        await change(tx, account, "5010");
        await tx.query("UPDATE trading_accounts SET balance=5000 WHERE id=$1", [account]);
      }),
    ).rejects.toMatchObject({ code: "23514" });
    expect(await state(account)).toMatchObject({
      balance: "5000.00000000",
      balance_version: "0",
      complete: true,
    });
    expect(await entries(account)).toHaveLength(1);
  });
  it("rejects unjournaled balance changes and version-only increments", async () => {
    const account = await insertAccount(database.client);
    for (const sql of [
      "UPDATE trading_accounts SET balance=5100 WHERE id=$1",
      "UPDATE trading_accounts SET balance_version=balance_version+1 WHERE id=$1",
      "UPDATE trading_accounts SET balance=5100,balance_version=balance_version+1 WHERE id=$1",
    ]) {
      await expect(database.client.query(sql, [account])).rejects.toMatchObject({ code: "23514" });
    }
    expect(await entries(account)).toHaveLength(1);
  });
  it("does not consume a mutation version for unchanged balances or status updates", async () => {
    const account = await insertAccount(database.client);
    await database.client.query(
      "UPDATE trading_accounts SET balance=balance,status='LOCKED',version=version+1 WHERE id=$1",
      [account],
    );
    await withTransaction(database.client.pool, (tx) => change(tx, account, "5000"));
    expect(await state(account)).toMatchObject({ balance_version: "0", complete: true });
    expect(await entries(account)).toHaveLength(1);
  });
  it("rejects PostgreSQL numeric NaN rather than treating it as financial evidence", async () => {
    const account = await insertAccount(database.client);
    await expect(
      withTransaction(database.client.pool, (tx) => change(tx, account, "NaN")),
    ).rejects.toMatchObject({ code: "23514" });
    expect(await state(account)).toMatchObject({
      balance: "5000.00000000",
      balance_version: "0",
      complete: true,
    });
  });
  it("keeps versions account-specific for two accounts changed in one transaction", async () => {
    const first = await insertAccount(database.client);
    const second = await insertAccount(database.client);
    await withTransaction(database.client.pool, async (tx) => {
      await change(tx, first, "5010");
      await change(tx, second, "4980");
    });
    expect(await state(first)).toMatchObject({
      balance: "5010.00000000",
      balance_version: "1",
      complete: true,
    });
    expect(await state(second)).toMatchObject({
      balance: "4980.00000000",
      balance_version: "1",
      complete: true,
    });
  });
  it("consumes the source on no-op UPDATE and requires a fresh identity for the next change", async () => {
    const account = await insertAccount(database.client);
    await expect(
      withTransaction(database.client.pool, async (tx) => {
        await change(tx, account, "5000");
        await tx.query("UPDATE trading_accounts SET balance=5100 WHERE id=$1", [account]);
      }),
    ).rejects.toMatchObject({ code: "23514" });
    expect(await entries(account)).toHaveLength(1);
  });
  it.each([null, "", "not-a-uuid"])(
    "rejects missing/invalid business event ID %s",
    async (eventId) => {
      const account = await insertAccount(database.client);
      await expect(
        withTransaction(database.client.pool, async (tx) => {
          await tx.query("SELECT set_config('prop_venturas.balance_mutation_source',$1,true)", [
            JSON.stringify({
              tradingAccountId: account,
              sourceType: "ADMIN_BALANCE_ADJUSTMENT",
              sourceEventId: eventId,
            }),
          ]);
          await tx.query("UPDATE trading_accounts SET balance=5100 WHERE id=$1", [account]);
        }),
      ).rejects.toHaveProperty("code", eventId === "not-a-uuid" ? "22P02" : "23514");
      expect(await entries(account)).toHaveLength(1);
    },
  );
  it("rejects a different account identity and unknown or anchor mutation sources", async () => {
    const account = await insertAccount(database.client);
    for (const source of [
      { tradingAccountId: randomUUID(), sourceType: "TRADE_SETTLEMENT" },
      { tradingAccountId: account, sourceType: "UNKNOWN" },
      { tradingAccountId: account, sourceType: "INITIAL_ACCOUNT" },
    ]) {
      await expect(
        withTransaction(database.client.pool, async (tx) => {
          await tx.query("SELECT set_config('prop_venturas.balance_mutation_source',$1,true)", [
            JSON.stringify({ ...source, sourceEventId: randomUUID() }),
          ]);
          await tx.query("UPDATE trading_accounts SET balance=5100 WHERE id=$1", [account]);
        }),
      ).rejects.toMatchObject({ code: "23514" });
    }
  });
  it("rejects a duplicate source event and rolls back the duplicate balance/version", async () => {
    const account = await insertAccount(database.client);
    const event = randomUUID();
    await withTransaction(database.client.pool, (tx) => change(tx, account, "5010", event));
    await expect(
      withTransaction(database.client.pool, (tx) => change(tx, account, "5020", event)),
    ).rejects.toMatchObject({ code: "23505" });
    expect(await state(account)).toMatchObject({
      balance: "5010.00000000",
      balance_version: "1",
      complete: true,
    });
    expect(await entries(account)).toHaveLength(2);
  });
  it("rejects forged and orphan INSERTs and UPDATE/DELETE tampering, even as table owner", async () => {
    const account = await insertAccount(database.client);
    for (const [before, delta, after] of [
      ["0", "5100", "5100"],
      ["5000", "10", "6000"],
      ["5000", "10", "5010"],
    ]) {
      await expect(
        database.client.query(
          "INSERT INTO balance_mutations(trading_account_id,balance_version,source_type,source_event_id,before_balance,delta,after_balance,history_status) VALUES($1,1,'TRADE_SETTLEMENT',$2,$3,$4,$5,'ANCHORED')",
          [account, randomUUID(), before, delta, after],
        ),
      ).rejects.toMatchObject({ code: "23514" });
    }
    for (const sql of [
      "UPDATE balance_mutations SET after_balance=0 WHERE trading_account_id=$1",
      "DELETE FROM balance_mutations WHERE trading_account_id=$1",
    ])
      await expect(database.client.query(sql, [account])).rejects.toMatchObject({ code: "23514" });
    expect(await entries(account)).toHaveLength(1);
  });
  it("rolls back both evidence and account and allows a same-source retry without a version gap", async () => {
    const account = await insertAccount(database.client);
    const event = randomUUID();
    await expect(
      withTransaction(database.client.pool, async (tx) => {
        await change(tx, account, "5100", event);
        throw new Error("ROLLBACK");
      }),
    ).rejects.toThrow("ROLLBACK");
    expect(await entries(account)).toHaveLength(1);
    await withTransaction(database.client.pool, (tx) => change(tx, account, "5100", event));
    expect(await state(account)).toMatchObject({ balance_version: "1", complete: true });
  });
  it("rolls back a provisioning anchor with the account", async () => {
    let account = "";
    await expect(
      withTransaction(database.client.pool, async (tx) => {
        account = await insertAccount(tx);
        throw new Error("PROVISIONING_ROLLBACK");
      }),
    ).rejects.toThrow("PROVISIONING_ROLLBACK");
    expect(await state(account)).toBeUndefined();
    expect(await entries(account)).toHaveLength(0);
  });
  it("serializes concurrent additive writers with an observed PostgreSQL wait", async () => {
    const account = await insertAccount(database.client);
    const first = await database.client.pool.connect();
    const second = await database.client.pool.connect();
    let waiting: Promise<unknown> | undefined;
    try {
      await first.query("BEGIN");
      await second.query("BEGIN");
      for (const connection of [first, second]) {
        await connection.query("SET LOCAL statement_timeout='8s'");
        await connection.query(
          "SELECT set_config('prop_venturas.balance_mutation_source',$1,true)",
          [
            JSON.stringify({
              tradingAccountId: account,
              sourceType: "ADMIN_BALANCE_ADJUSTMENT",
              sourceEventId: randomUUID(),
            }),
          ],
        );
      }
      await first.query("UPDATE trading_accounts SET balance=balance+10 WHERE id=$1", [account]);
      const pid = (await second.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]
        ?.pid;
      waiting = second.query("UPDATE trading_accounts SET balance=balance+20 WHERE id=$1", [
        account,
      ]);
      // Retain rejection until cleanup, including when the observation assertion fails.
      void waiting.catch(() => undefined);
      const deadline = Date.now() + 3000;
      let blocked = false;
      while (Date.now() < deadline) {
        blocked =
          (
            await database.client.query<{ blocked: boolean }>(
              "SELECT cardinality(pg_blocking_pids($1))>0 AS blocked",
              [pid],
            )
          ).rows[0]?.blocked === true;
        if (blocked) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(blocked).toBe(true);
      await first.query("COMMIT");
      await waiting;
      await second.query("COMMIT");
      expect(await state(account)).toMatchObject({
        balance: "5030.00000000",
        balance_version: "2",
        complete: true,
      });
      expect((await entries(account)).slice(1)).toMatchObject([
        { before_balance: "5000.00000000", after_balance: "5010.00000000" },
        { before_balance: "5010.00000000", after_balance: "5030.00000000" },
      ]);
    } finally {
      await first.query("ROLLBACK");
      if (waiting !== undefined) await waiting.catch(() => undefined);
      await second.query("ROLLBACK");
      first.release();
      second.release();
    }
  }, 15_000);
  it("upgrades populated legacy data without fabricated anchors or changing original financial state", async () => {
    const folder = await mkdtemp(join(tmpdir(), "prop-venturas-balance-pre35-"));
    let legacy: IsolatedTestDatabase | undefined;
    try {
      await mkdir(join(folder, "meta"));
      const journal = JSON.parse(
        await readFile(join(migrationsFolder, "meta/_journal.json"), "utf8"),
      ) as { entries: { tag: string }[] };
      const entries = journal.entries.slice(0, 35);
      await writeFile(join(folder, "meta/_journal.json"), JSON.stringify({ ...journal, entries }));
      await Promise.all(
        entries.map((entry) =>
          copyFile(join(migrationsFolder, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`)),
        ),
      );
      legacy = await createIsolatedTestDatabase({
        authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
        migrationsFolder: folder,
      });
      await insertUser(legacy);
      const account = await insertAccount(legacy.client);
      await legacy.client.query("UPDATE trading_accounts SET balance=4900 WHERE id=$1", [account]);
      const before = (
        await legacy.client.query("SELECT * FROM trading_accounts WHERE id=$1", [account])
      ).rows[0];
      const evidenceEntries = journal.entries.slice(0, 36);
      await writeFile(
        join(folder, "meta/_journal.json"),
        JSON.stringify({ ...journal, entries: evidenceEntries }),
      );
      await copyFile(
        join(migrationsFolder, `${evidenceEntries[35]!.tag}.sql`),
        join(folder, `${evidenceEntries[35]!.tag}.sql`),
      );
      await applyMigrations({ database: legacy.client.db, migrationsFolder: folder });
      await applyMigrations({ database: legacy.client.db, migrationsFolder: folder });
      expect(
        (await legacy.client.query("SELECT * FROM trading_accounts WHERE id=$1", [account]))
          .rows[0],
      ).toEqual({ ...before, balance_version: "0", balance_history_status: "LEGACY_UNANCHORED" });
      expect(
        (
          await legacy.client.query("SELECT * FROM balance_mutations WHERE trading_account_id=$1", [
            account,
          ])
        ).rows,
      ).toHaveLength(0);
      // This database stops at 0036, before migration 0057 renames the transaction setting that
      // the installed trigger reads, so the marker is written under the name that trigger knows.
      await withTransaction(legacy.client.pool, async (tx) => {
        await tx.query("SELECT set_config('pipzora.balance_mutation_source', $1, true)", [
          JSON.stringify({
            tradingAccountId: account,
            sourceType: "ADMIN_BALANCE_ADJUSTMENT",
            sourceEventId: randomUUID(),
          }),
        ]);
        await tx.query("UPDATE trading_accounts SET balance=$2 WHERE id=$1", [account, "4910"]);
      });
      expect(
        (
          await legacy.client.query(
            "SELECT balance_version::text,history_status,before_balance::text,delta::text,after_balance::text FROM balance_mutations WHERE trading_account_id=$1",
            [account],
          )
        ).rows,
      ).toEqual([
        {
          balance_version: "1",
          history_status: "LEGACY_UNANCHORED",
          before_balance: "4900.00000000",
          delta: "10.00000000",
          after_balance: "4910.00000000",
        },
      ]);
      expect(
        (
          await legacy.client.query(
            "SELECT public.trading_balance_history_complete($1) AS complete",
            [account],
          )
        ).rows[0],
      ).toEqual({ complete: false });
      await expect(
        legacy.client.query(
          "UPDATE trading_accounts SET balance_history_status='ANCHORED' WHERE id=$1",
          [account],
        ),
      ).rejects.toMatchObject({ code: "23514" });
    } finally {
      if (legacy !== undefined) {
        await legacy.close();
        await legacy.destroy();
      }
      await rm(folder, { recursive: true, force: true });
    }
  }, 30_000);
});
