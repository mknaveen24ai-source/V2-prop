import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";

const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
const NOW = new Date("2026-08-31T10:00:00.000Z");

describe("multi-account checkout and platform limits foundation", () => {
  let testDatabase: IsolatedTestDatabase;

  beforeAll(async () => {
    const config = loadDatabaseToolingConfig();
    testDatabase = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(config),
      migrationsFolder,
    });
  }, 30_000);

  afterEach(async () => resetDatabaseTables(testDatabase));

  afterAll(async () => {
    if (testDatabase !== undefined) {
      await testDatabase.close();
      await testDatabase.destroy();
    }
  });

  it("applies 69 migrations with 180 application tables and launch limits of ten", async () => {
    const tables = await testDatabase.client.query<{ count: string }>(
      "SELECT COUNT(*) AS count FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'",
      [],
    );
    const migrations = await testDatabase.client.query<{ count: string }>(
      "SELECT COUNT(*) AS count FROM drizzle.__drizzle_migrations",
      [],
    );
    const limits = await testDatabase.client.query<
      {
        id: number;
        max_active_challenges_per_user: number;
        max_funded_accounts_per_user: number;
      } & Record<string, unknown>
    >(
      "SELECT id,max_active_challenges_per_user,max_funded_accounts_per_user FROM platform_limits",
      [],
    );

    expect(tables.rows[0]?.count).toBe("180");
    expect(migrations.rows[0]?.count).toBe("69");
    expect(limits.rows).toEqual([
      { id: 1, max_active_challenges_per_user: 10, max_funded_accounts_per_user: 10 },
    ]);
  });

  it.each([1, 10])("accepts configured account caps of %i", async (cap) => {
    await expect(
      testDatabase.client.query(
        "UPDATE platform_limits SET max_active_challenges_per_user=$1,max_funded_accounts_per_user=$1 WHERE id=1",
        [cap],
      ),
    ).resolves.toMatchObject({ rowCount: 1 });
  });

  it.each([-1, 0, 11])("rejects configured account caps of %i", async (cap) => {
    await expect(
      testDatabase.client.query(
        "UPDATE platform_limits SET max_active_challenges_per_user=$1 WHERE id=1",
        [cap],
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("requires explicit post-0013 checkout and checkout-only Payment authority", async () => {
    const userId = randomUUID();
    const productId = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO users (id,display_number,email_normalized,email_original,status,created_at,updated_at)
       VALUES ($1,13001,$2,$2,'ACTIVE',$3,$3)`,
      [userId, `${userId}@example.test`, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO challenge_products
         (id,product_version,challenge_type,account_size,base_price,currency,status,created_at,updated_at)
       VALUES ($1,1,'ONE_STEP',10000,10,'USD','ACTIVE',$2,$2)`,
      [productId, NOW],
    );
    await expect(
      testDatabase.client.query(
        `INSERT INTO challenge_orders
           (id,public_order_id,user_id,challenge_product_id,product_snapshot,base_amount,
            discount_amount,final_amount,currency,code_application_type,status,created_at,updated_at)
         VALUES ($1,$2,$3,$4,'{}',10,0,10,'USD','NONE','CREATED',$5,$5)`,
        [randomUUID(), randomUUID(), userId, productId, NOW],
      ),
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "challenge_orders_source_relation_check",
    });

    const legacyColumn = await testDatabase.client.query<
      { exists: boolean } & Record<string, unknown>
    >(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.columns
          WHERE table_schema='public' AND table_name='payments' AND column_name='challenge_order_id'
       ) AS exists`,
      [],
    );
    const triggers = await testDatabase.client.query<
      { trigger_name: string } & Record<string, unknown>
    >(
      `SELECT trigger.tgname AS trigger_name
         FROM pg_trigger AS trigger
         JOIN pg_class AS table_class ON table_class.oid=trigger.tgrelid
        WHERE NOT trigger.tgisinternal
          AND table_class.relname IN ('challenge_orders','payments')
        ORDER BY trigger.tgname`,
      [],
    );
    expect(legacyColumn.rows[0]?.exists).toBe(false);
    expect(triggers.rows).toEqual([
      { trigger_name: "a0_legacy_seal_payments" },
      { trigger_name: "challenge_orders_competition_reward_authority" },
      { trigger_name: "lifecycle_authority_b4_payments" },
      { trigger_name: "payments_billing_guard" },
      { trigger_name: "payments_intent_fingerprint_guard" },
      { trigger_name: "payments_weekly_checkout_guard" },
    ]);
  });
});
