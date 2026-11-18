import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  insertChallengeCheckoutFixture,
  resetDatabaseTables,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";

const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
const NOW = new Date("2026-09-01T12:00:00.000Z");

describe("Challenge reset order persistence contract", () => {
  let testDatabase: IsolatedTestDatabase;
  let userId: string;
  let checkoutId: string;
  let attemptId: string;

  beforeAll(async () => {
    const config = loadDatabaseToolingConfig();
    testDatabase = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(config),
      migrationsFolder,
    });
  }, 30_000);

  beforeEach(async () => {
    userId = randomUUID();
    const productId = randomUUID();
    checkoutId = randomUUID();
    const orderId = randomUUID();
    const challengeId = randomUUID();
    const phaseId = randomUUID();
    const accountId = randomUUID();
    attemptId = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO users
         (id,display_number,email_normalized,email_original,status,created_at,updated_at,version)
       VALUES ($1,260001,$2,$2,'ACTIVE',$3,$3,0)`,
      [userId, `${userId}@example.test`, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO challenge_products
         (id,product_version,challenge_type,account_size,base_price,currency,status,created_at,updated_at)
       VALUES ($1,1,'ONE_STEP',10000,100,'USD','ACTIVE',$2,$2)`,
      [productId, NOW],
    );
    await insertChallengeCheckoutFixture(testDatabase, {
      checkoutId,
      userId,
      challengeProductId: productId,
      productSnapshot: { version: 1 },
      unitBaseAmount: "100.00000000",
      unitFinalAmount: "100.00000000",
      status: "COMPLETED",
      createdAt: NOW,
    });
    await testDatabase.client.query(
      `INSERT INTO challenge_orders
         (id,public_order_id,checkout_id,user_id,challenge_product_id,product_snapshot,base_amount,
          final_amount,currency,code_application_type,status,created_at,updated_at)
       VALUES ($1,$2,$3,$4,$5,'{}'::jsonb,100,100,'USD','NONE','COMPLETED',$6,$6)`,
      [orderId, `RESET-${orderId}`, checkoutId, userId, productId, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO challenges
         (id,user_id,challenge_order_id,challenge_type,original_account_size,product_version,
          current_phase_number,status,created_at,failed_at,version)
       VALUES ($1,$2,$3,'ONE_STEP',10000,1,1,'FAILED',$4,$4,0)`,
      [challengeId, userId, orderId, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO challenge_phases
         (id,challenge_id,phase_number,rule_snapshot,profit_target_pct,status,created_at,completed_at)
       VALUES ($1,$2,1,'{}'::jsonb,15,'FAILED',$3,$3)`,
      [phaseId, challengeId, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO trading_accounts
         (id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,
          floating_pnl_snapshot,realized_pnl_snapshot,status,rule_snapshot,rule_snapshot_version,
          created_at,updated_at,activated_at,closed_at,version)
       VALUES ($1,$2,$3,'CHALLENGE','USD',10000,9900,9900,0,-100,'FAILED','{}'::jsonb,1,
               $4,$4,$4,$4,0)`,
      [accountId, userId, `RESET-${accountId}`, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO challenge_phase_attempts
         (id,challenge_phase_id,attempt_number,trading_account_id,public_account_id,
          base_public_number,started_at,status,created_at,completed_at,failed_at,version)
       VALUES ($1,$2,1,$3,$4,260001,$5,'FAILED',$5,$5,$5,0)`,
      [attemptId, phaseId, accountId, `RESET-${attemptId}`, NOW],
    );
  });

  afterEach(async () => resetDatabaseTables(testDatabase));

  afterAll(async () => {
    if (testDatabase !== undefined) {
      await testDatabase.close();
      await testDatabase.destroy();
    }
  }, 30_000);

  async function insertReset(status = "AWAITING_PAYMENT", key = randomUUID()): Promise<string> {
    const id = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO challenge_reset_orders
         (id,failed_attempt_id,reset_pnl,reset_price,price_currency,status,idempotency_key,
          created_at,updated_at,version)
       VALUES ($1,$2,-100,100,'USD',$3,$4,$5,$5,0)`,
      [id, attemptId, status, key, NOW],
    );
    return id;
  }

  it("locks the 70-migration, 180-table schema and exact reset-order columns", async () => {
    const migrations = await testDatabase.client.query<{ count: string }>(
      "SELECT COUNT(*) AS count FROM drizzle.__drizzle_migrations",
      [],
    );
    const tables = await testDatabase.client.query<{ count: string }>(
      "SELECT COUNT(*) AS count FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'",
      [],
    );
    const columns = await testDatabase.client.query<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='challenge_reset_orders' ORDER BY ordinal_position",
      [],
    );
    expect(migrations.rows[0]?.count).toBe("71");
    expect(tables.rows[0]?.count).toBe("180");
    expect(columns.rows.map((row) => row.column_name)).toEqual([
      "id",
      "failed_attempt_id",
      "new_attempt_id",
      "reset_pnl",
      "reset_price",
      "price_currency",
      "status",
      "idempotency_key",
      "created_at",
      "updated_at",
      "applied_at",
      "version",
    ]);
  });

  it("allows only one simultaneously valid reset order while retaining retryable history", async () => {
    const first = await insertReset();
    await expect(insertReset()).rejects.toMatchObject({ code: "23505" });
    await testDatabase.client.query(
      "UPDATE challenge_reset_orders SET status='CANCELLED' WHERE id=$1",
      [first],
    );
    const retry = await insertReset();
    await testDatabase.client.query(
      "UPDATE challenge_reset_orders SET status='COMPLETED' WHERE id=$1",
      [retry],
    );
    await expect(insertReset()).rejects.toMatchObject({ code: "23505" });
  });

  it("accepts only an explicit CHALLENGE_RESET payment owner and enforces one payment", async () => {
    const resetOrderId = await insertReset();
    const insertPayment = (id: string, resetId: string | null, checkout: string | null) =>
      testDatabase.client.query(
        `INSERT INTO payments
           (id,public_payment_id,idempotency_key,user_id,purpose,challenge_checkout_id,
            challenge_reset_order_id,funded_reset_id,asset,status,provider,provider_metadata,
            created_at,updated_at,version)
         VALUES ($1,$2,$3,$4,'CHALLENGE_RESET',$5,$6,NULL,'BTC','CREATED','TEST','{}',$7,$7,0)`,
        [id, `PAY-${id}`, `KEY-${id}`, userId, checkout, resetId, NOW],
      );
    await insertPayment(randomUUID(), resetOrderId, null);
    await expect(insertPayment(randomUUID(), resetOrderId, null)).rejects.toMatchObject({
      code: "23505",
    });
    await expect(insertPayment(randomUUID(), resetOrderId, checkoutId)).rejects.toMatchObject({
      code: "23514",
    });
    await expect(insertPayment(randomUUID(), null, null)).rejects.toMatchObject({ code: "23514" });
  });

  it("enforces reset price, currency, status, version, and NO ACTION attempt ownership", async () => {
    await expect(
      testDatabase.client.query(
        `INSERT INTO challenge_reset_orders
           (id,failed_attempt_id,reset_pnl,reset_price,price_currency,status,idempotency_key,
            created_at,updated_at,version)
         VALUES ($1,$2,0,0,'USD','AWAITING_PAYMENT',$3,$4,$4,0)`,
        [randomUUID(), attemptId, randomUUID(), NOW],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    const resetOrderId = await insertReset();
    await expect(
      testDatabase.client.query("DELETE FROM challenge_phase_attempts WHERE id=$1", [attemptId]),
    ).rejects.toMatchObject({ code: "23503" });
    await expect(
      testDatabase.client.query(
        "UPDATE challenge_reset_orders SET price_currency='EUR' WHERE id=$1",
        [resetOrderId],
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });
});
