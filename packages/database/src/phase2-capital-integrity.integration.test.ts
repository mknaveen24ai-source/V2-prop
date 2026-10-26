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
});
