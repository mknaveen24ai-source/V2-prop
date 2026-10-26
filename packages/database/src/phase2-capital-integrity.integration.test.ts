import { inspectMigration0040 } from "./operations/migration-0040-preflight.js";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { applyMigrations } from "./migrations/migrate.js";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withTransaction, type DatabaseTransaction } from "./transactions/index.js";
import { setBalanceMutationSource } from "./operations/index.js";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";

const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
const NOW = new Date("2026-10-15T10:00:00Z");

describe("Phase 2 database capital evidence", () => {
  let database: IsolatedTestDatabase;
  let user: string;
  beforeAll(async () => {
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
    await setDatabaseRiskClock(database, NOW);
    user = randomUUID();
    await database.client.query(
      "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,404040,'capital@test.example','capital@test.example','ACTIVE',$2,$2)",
      [user, NOW],
    );
  }, 30_000);
  afterAll(async () => {
    if (database !== undefined) {
      await database.close();
      await database.destroy();
    }
  });

  async function header(tx: DatabaseTransaction, type = "PAYOUT_DEBIT") {
    const id = randomUUID();
    await tx.query(
      `INSERT INTO ledger_transactions(id,transaction_type,source_type,source_id,idempotency_key,status,occurred_at,posted_at,created_at)
      VALUES($1,$2,'PAYOUT',$3,$4,'POSTED',$5,$5,$5)`,
      [id, type, randomUUID(), randomUUID(), NOW],
    );
    return id;
  }
  async function entry(
    tx: DatabaseTransaction,
    id: string,
    direction: string,
    amount: string,
    currency = "USD",
  ) {
    await tx.query(
      `INSERT INTO ledger_entries(id,ledger_transaction_id,ledger_scope,entry_type,direction,amount,currency,created_at)
      VALUES($1,$2,'PLATFORM','CAPITAL_PROOF',$3,$4,$5,$6)`,
      [randomUUID(), id, direction, amount, currency, NOW],
    );
  }
  it("commits one balanced capital posting and rejects later financial edits and appended pairs", async () => {
    const id = await withTransaction(database.client.pool, async (tx) => {
      const id = await header(tx);
      await entry(tx, id, "DEBIT", "100");
      await entry(tx, id, "CREDIT", "100");
      return id;
    });
    for (const sql of [
      "UPDATE ledger_entries SET amount=101 WHERE ledger_transaction_id=$1",
      "DELETE FROM ledger_entries WHERE ledger_transaction_id=$1",
      "UPDATE ledger_transactions SET metadata='{}' WHERE id=$1",
      "DELETE FROM ledger_transactions WHERE id=$1",
    ])
      await expect(database.client.query(sql, [id])).rejects.toMatchObject({ code: "23514" });
    await expect(
      withTransaction(database.client.pool, async (tx) => {
        await entry(tx, id, "DEBIT", "1");
        await entry(tx, id, "CREDIT", "1");
      }),
    ).rejects.toMatchObject({ code: "23514" });
    expect(
      (
        await database.client.query(
          "SELECT count(*)::int AS count FROM ledger_entries WHERE ledger_transaction_id=$1",
          [id],
        )
      ).rows[0],
    ).toEqual({ count: 2 });
  });
  it.each(["empty", "imbalance", "currency", "NaN"])(
    "rolls back %s capital evidence at commit",
    async (scenario) => {
      await expect(
        withTransaction(database.client.pool, async (tx) => {
          const id = await header(tx, "ADMIN_FORCE_BALANCE_ADJUSTMENT");
          if (scenario !== "empty") {
            await entry(tx, id, "DEBIT", scenario === "NaN" ? "NaN" : "100");
            await entry(tx, id, "CREDIT", "99", scenario === "currency" ? "EUR" : "USD");
          }
        }),
      ).rejects.toMatchObject({ code: "23514" });
    },
  );
  it("keeps unrelated legacy ledger semantics available without retroactively fabricating entries", async () => {
    await withTransaction(database.client.pool, async (tx) => {
      await header(tx, "LEGACY_UNVERIFIED_PROOF");
    });
  });
  it("preserves funded static authority after capital credits/debits and rejects at-floor or floor-moving writes", async () => {
    const id = randomUUID();
    await database.client.query(
      `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at)
      VALUES($1::uuid,$2,$1::uuid::text,'FUNDED','USD',5000,5000,5000,0,0,'ACTIVE','{}',1,$3,$3)`,
      [id, user, NOW],
    );
    await database.client.query(
      `INSERT INTO drawdown_states(trading_account_id,drawdown_type,reference_balance,current_floor,rule_percent,updated_at) VALUES($1,'STATIC',5000,4900,2,$2)`,
      [id, NOW],
    );
    for (const amount of ["5100", "5000"]) {
      await withTransaction(database.client.pool, async (tx) => {
        await setBalanceMutationSource(tx, {
          tradingAccountId: id,
          sourceType: "ADMIN_BALANCE_ADJUSTMENT",
          sourceEventId: randomUUID(),
        });
        await tx.query("UPDATE trading_accounts SET balance=$2,equity_snapshot=$2 WHERE id=$1", [
          id,
          amount,
        ]);
      });
    }
    await expect(
      withTransaction(database.client.pool, async (tx) => {
        await setBalanceMutationSource(tx, {
          tradingAccountId: id,
          sourceType: "ADMIN_BALANCE_ADJUSTMENT",
          sourceEventId: randomUUID(),
        });
        await tx.query(
          "UPDATE trading_accounts SET balance=4900,equity_snapshot=4900 WHERE id=$1",
          [id],
        );
      }),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      database.client.query(
        "UPDATE drawdown_states SET current_floor=4998 WHERE trading_account_id=$1",
        [id],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      database.client.query("UPDATE trading_accounts SET starting_balance=5100 WHERE id=$1", [id]),
    ).rejects.toMatchObject({ code: "23514" });
    expect(
      (
        await database.client.query(
          `SELECT t.balance::text,a.status,d.current_floor::text FROM trading_accounts t JOIN account_day_authorities a ON a.trading_account_id=t.id JOIN drawdown_states d ON d.trading_account_id=t.id WHERE t.id=$1`,
          [id],
        )
      ).rows[0],
    ).toEqual({ balance: "5000.00000000", status: "OPEN", current_floor: "4900.00000000" });
  });
  it.each([
    [null, "4900"],
    ["5000", null],
  ])(
    "rejects ADOPTED policy evidence with missing principal %s or floor %s",
    async (original, floor) => {
      const id = randomUUID();
      await database.client.query(
        `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at)
      VALUES($1::uuid,$2,$1::uuid::text,'FUNDED','USD',5000,5000,5000,0,0,'ACTIVE','{}',1,$3,$3)`,
        [id, user, NOW],
      );
      await expect(
        database.client.query(
          `INSERT INTO funded_risk_policy_adoptions(trading_account_id,policy_version,original_funded_size,fixed_floor,previous_rule_snapshot,previous_rule_snapshot_version,disposition)
      VALUES($1,'FUNDED_STATIC_ONLY_2026_10',$2,$3,'{}',1,'ADOPTED')`,
          [id, original, floor],
        ),
      ).rejects.toMatchObject({ code: "23514" });
    },
  );

  it("upgrades populated 0039 history through 0044 without changing financial snapshots or immutable daily evidence", async () => {
    const folder = await mkdtemp(join(tmpdir(), "prop-venturas-phase2-pre40-"));
    let legacy: IsolatedTestDatabase | undefined;
    try {
      await mkdir(join(folder, "meta"));
      const journal = JSON.parse(
        await readFile(join(migrationsFolder, "meta/_journal.json"), "utf8"),
      ) as { entries: { tag: string }[] };
      const entries = journal.entries.slice(0, 40);
      await writeFile(join(folder, "meta/_journal.json"), JSON.stringify({ ...journal, entries }));
      await Promise.all(
        entries.map((e) =>
          copyFile(join(migrationsFolder, `${e.tag}.sql`), join(folder, `${e.tag}.sql`)),
        ),
      );
      legacy = await createIsolatedTestDatabase({
        authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
        migrationsFolder: folder,
      });
      await setDatabaseRiskClock(legacy, NOW);
      const client = legacy.client;
      const userId = randomUUID(),
        account = randomUUID(),
        orphan = randomUUID(),
        checkout = randomUUID(),
        order = randomUUID(),
        challenge = randomUUID(),
        funded = randomUUID();
      await client.query(
        "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,404041,'upgrade@test.example','upgrade@test.example','ACTIVE',$2,$2)",
        [userId, NOW],
      );
      const product = (
        await client.query<{ id: string }>(
          "SELECT id FROM challenge_products WHERE account_size=5000 LIMIT 1",
          [],
        )
      ).rows[0]!["id"];
      await client.query(
        `INSERT INTO challenge_checkouts(id,public_checkout_id,user_id,challenge_product_id,product_snapshot,quantity,unit_base_amount,unit_discount_amount,unit_final_amount,total_base_amount,total_discount_amount,total_final_amount,currency,code_application_type,status,idempotency_key,request_fingerprint,created_at,updated_at,completed_at,version)
        VALUES($1::uuid,$1::uuid::text,$2,$3,'{}',1,10,0,10,10,0,10,'USD','NONE','COMPLETED',$1::uuid::text,$1::uuid::text,$4,$4,$4,0)`,
        [checkout, userId, product, NOW],
      );
      await client.query(
        `INSERT INTO challenge_orders(id,public_order_id,checkout_id,user_id,challenge_product_id,product_snapshot,base_amount,discount_amount,final_amount,currency,code_application_type,status,created_at,updated_at,completed_at,version)
        VALUES($1::uuid,$1::uuid::text,$2,$3,$4,'{}',10,0,10,'USD','NONE','COMPLETED',$5,$5,$5,0)`,
        [order, checkout, userId, product, NOW],
      );
      await client.query(
        `INSERT INTO challenges(id,user_id,challenge_order_id,challenge_type,original_account_size,product_version,current_phase_number,status,created_at,completed_at,version)
        VALUES($1,$2,$3,'ONE_STEP',5000,1,1,'PASSED',$4,$4,1)`,
        [challenge, userId, order, NOW],
      );
      await client.query(
        `INSERT INTO funded_accounts(id,user_id,source_challenge_id,public_account_id,public_number,mode,original_funded_size,current_funded_size,status,activated_at,created_at,updated_at)
        VALUES($1,$2,$3,$1::uuid::text,404041,'SCALING',5000,5000,'ACTIVE',$4,$4,$4)`,
        [funded, userId, challenge, NOW],
      );
      for (const id of [account, orphan])
        await client.query(
          `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at)
        VALUES($1::uuid,$2,$1::uuid::text,'FUNDED','USD',5000,5000,5000,0,0,'ACTIVE','{"dailyLossPercent":"2","dailyLossEnabled":true,"maxDrawdownPercent":"2"}',1,$3,$3)`,
          [id, userId, NOW],
        );
      await client.query(
        `INSERT INTO funded_account_instances(id,funded_account_id,trading_account_id,instance_number,status,started_at) VALUES($1,$2,$3,1,'ACTIVE',$4)`,
        [randomUUID(), funded, account, NOW],
      );
      await client.query(
        `INSERT INTO drawdown_states(trading_account_id,drawdown_type,reference_balance,current_floor,rule_percent,updated_at) VALUES($1,'STATIC',5300,5194,2,$2)`,
        [account, NOW],
      );
      await client.query(
        `INSERT INTO daily_risk_states(id,trading_account_id,broker_trading_day,reference_balance,reference_equity,daily_reference,daily_floor,reference_source,captured_at,rule_snapshot_version)
        VALUES($1,$2,'2026-10-15',5000,5000,5000,4900,'STARTING_BALANCE',$3,1)`,
        [randomUUID(), account, NOW],
      );
      await withTransaction(client.pool, async (tx) => {
        // This database stops at 0044, before migration 0057 renames the transaction setting
        // the installed trigger reads, so the marker is written under the name it knows.
        await tx.query("SELECT set_config('pipzora.balance_mutation_source', $1, true)", [
          JSON.stringify({
            tradingAccountId: account,
            sourceType: "ADMIN_BALANCE_ADJUSTMENT",
            sourceEventId: randomUUID(),
          }),
        ]);
        await tx.query(
          "UPDATE trading_accounts SET balance=5100,equity_snapshot=5100 WHERE id=$1",
          [account],
        );
      });
      const oldLedger = randomUUID();
      await client.query(
        `INSERT INTO ledger_transactions(id,transaction_type,source_type,source_id,idempotency_key,status,occurred_at,posted_at,created_at)
        VALUES($1,'ADMIN_FORCE_BALANCE_ADJUSTMENT','HISTORICAL_FIXTURE',$2,$1::uuid::text,'POSTED',$3,$3,$3)`,
        [oldLedger, account, NOW],
      );
      async function immutable() {
        return (
          await client.query(
            `SELECT
        (SELECT to_jsonb(t) FROM trading_accounts t WHERE id=$1) AS account,
        (SELECT jsonb_agg(to_jsonb(s)) FROM daily_risk_states s WHERE trading_account_id=$1) AS daily,
        (SELECT jsonb_agg(to_jsonb(b) ORDER BY balance_version) FROM balance_mutations b WHERE trading_account_id=$1) AS journal,
        (SELECT to_jsonb(l) FROM ledger_transactions l WHERE id=$2) AS ledger`,
            [account, oldLedger],
          )
        ).rows[0];
      }
      const before = await immutable();
      const preflight = await inspectMigration0040(client, migrationsFolder, [
        "phase3_missing_runtime_role",
      ]);
      expect(preflight).toMatchObject({
        readOnly: true,
        appliedMigrations: 40,
        migration0040AlreadyApplied: false,
        outcomes: {
          funded_accounts: 2,
          likely_adopted: 1,
          likely_quarantined: 1,
          missing_principal_mapping: 1,
        },
      });
      expect(preflight.blockers).toContain("RUNTIME_FUNCTION_GRANTS_REQUIRE_REVIEW");
      expect(JSON.stringify(preflight)).not.toContain(account);
      expect(await immutable()).toEqual(before);
      // Populate the exact Phase 2 baseline before applying only the forward Phase 3 delta.
      const through40 = journal.entries.slice(0, 41);
      await copyFile(
        join(migrationsFolder, "0040_phase2_financial_correctness.sql"),
        join(folder, "0040_phase2_financial_correctness.sql"),
      );
      await writeFile(
        join(folder, "meta/_journal.json"),
        JSON.stringify({ ...journal, entries: through40 }),
      );
      await applyMigrations({ database: client.db, migrationsFolder: folder });
      const phase2Before = await immutable();
      const authorityBefore = (
        await client.query(
          "SELECT to_jsonb(a) AS evidence FROM account_day_authorities a ORDER BY trading_account_id",
          [],
        )
      ).rows;
      // This proof preserves purchased retired 5k history through the historical 0044
      // boundary. Migration 0045 must refuse referenced history; that refusal is
      // covered by legacy-catalog-purge.integration.test.ts rather than bypassed here.
      const through44 = journal.entries.slice(0, 45);
      await Promise.all(
        through44
          .slice(41)
          .map((entry) =>
            copyFile(join(migrationsFolder, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`)),
          ),
      );
      await writeFile(
        join(folder, "meta/_journal.json"),
        JSON.stringify({ ...journal, entries: through44 }),
      );
      await applyMigrations({ database: client.db, migrationsFolder: folder });
      expect(await immutable()).toEqual(phase2Before);
      expect(
        (
          await client.query(
            "SELECT to_jsonb(a) AS evidence FROM account_day_authorities a ORDER BY trading_account_id",
            [],
          )
        ).rows,
      ).toEqual(authorityBefore);
      expect(
        (await client.query("SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations", []))
          .rows[0]!["n"],
      ).toBe(45);
      await applyMigrations({ database: client.db, migrationsFolder: folder });
      expect(await immutable()).toEqual(before);
      expect(
        (
          await client.query(
            "SELECT reference_balance::text,current_floor::text FROM drawdown_states WHERE trading_account_id=$1",
            [account],
          )
        ).rows[0],
      ).toEqual({ reference_balance: "5000.00000000", current_floor: "4900.00000000" });
      expect(
        (
          await client.query(
            "SELECT disposition,previous_drawdown->>'current_floor' AS prior_floor FROM funded_risk_policy_adoptions WHERE trading_account_id=$1",
            [account],
          )
        ).rows[0],
      ).toEqual({ disposition: "ADOPTED", prior_floor: "5194.00000000" });
      expect(
        (
          await client.query(
            "SELECT status,blocked_reason FROM account_day_authorities WHERE trading_account_id=$1",
            [account],
          )
        ).rows[0],
      ).toEqual({ status: "OPEN", blocked_reason: null });
      expect(
        (
          await client.query(
            "SELECT disposition FROM funded_risk_policy_adoptions WHERE trading_account_id=$1",
            [orphan],
          )
        ).rows[0],
      ).toEqual({ disposition: "QUARANTINED" });
      await expect(
        client.query("DELETE FROM funded_risk_policy_adoptions WHERE trading_account_id=$1", [
          account,
        ]),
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
