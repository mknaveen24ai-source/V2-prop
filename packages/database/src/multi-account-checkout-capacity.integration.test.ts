import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";
import { applyMigrations } from "./migrations/migrate.js";

const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
const NOW = new Date("2026-08-31T10:00:00.000Z");
const HISTORICAL_COMPLETED_AT = new Date("2026-01-01T12:30:00.000Z");

async function createPre0013MigrationsFolder(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "propfirm-pre-0013-"));
  const metaFolder = join(folder, "meta");
  await mkdir(metaFolder);
  const journalSource = JSON.parse(
    await readFile(join(migrationsFolder, "meta", "_journal.json"), "utf8"),
  ) as {
    readonly dialect: string;
    readonly entries: readonly { readonly tag: string }[];
    readonly version: string;
  };
  const entries = journalSource.entries.slice(0, 13);
  await writeFile(
    join(metaFolder, "_journal.json"),
    `${JSON.stringify({ ...journalSource, entries }, null, 2)}\n`,
  );
  await Promise.all(
    entries.map((entry) =>
      copyFile(join(migrationsFolder, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`)),
    ),
  );
  return folder;
}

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

  it("applies 47 migrations with 142 application tables and launch limits of ten", async () => {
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

    expect(tables.rows[0]?.count).toBe("142");
    expect(migrations.rows[0]?.count).toBe("47");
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
      { trigger_name: "challenge_orders_competition_reward_authority" },
      { trigger_name: "payments_billing_guard" },
      { trigger_name: "payments_weekly_checkout_guard" },
    ]);
  });

  it("upgrades populated pre-0013 commerce history through 0044 without losing evidence", async () => {
    const partialMigrationsFolder = await createPre0013MigrationsFolder();
    let upgradeDatabase: IsolatedTestDatabase | undefined;
    try {
      const config = loadDatabaseToolingConfig();
      upgradeDatabase = await createIsolatedTestDatabase({
        authorization: authorizeDestructiveTestDatabase(config),
        migrationsFolder: partialMigrationsFolder,
      });
      const userId = randomUUID();
      const productId = randomUUID();
      const orderId = randomUUID();
      const challengeId = randomUUID();
      const paymentId = randomUUID();
      await upgradeDatabase.client.query(
        `INSERT INTO users (id,display_number,email_normalized,email_original,status,created_at,updated_at)
         VALUES ($1,13002,$2,$2,'ACTIVE',$3,$3)`,
        [userId, `${userId}@example.test`, NOW],
      );
      await upgradeDatabase.client.query(
        `INSERT INTO challenge_products
           (id,product_version,challenge_type,account_size,base_price,currency,status,created_at,updated_at)
         VALUES ($1,1,'ONE_STEP',10000,100,'USD','ACTIVE',$2,$2)`,
        [productId, NOW],
      );
      await upgradeDatabase.client.query(
        `INSERT INTO challenge_orders
           (id,public_order_id,user_id,challenge_product_id,product_snapshot,base_amount,
            discount_amount,final_amount,currency,code_application_type,status,created_at,
            updated_at,completed_at,version)
         VALUES ($1,$2,$3,$4,$5::jsonb,100,20,80,'USD','COUPON','REFUNDED',$6,$6,$7,3)`,
        [
          orderId,
          randomUUID(),
          userId,
          productId,
          JSON.stringify({ schemaVersion: 1, historical: true }),
          NOW,
          HISTORICAL_COMPLETED_AT,
        ],
      );
      await upgradeDatabase.client.query(
        `INSERT INTO challenges
           (id,user_id,challenge_order_id,challenge_type,original_account_size,product_version,
            current_phase_number,status,created_at,completed_at,version)
         VALUES ($1,$2,$3,'ONE_STEP',10000,1,1,'PASSED',$4,$5,2)`,
        [challengeId, userId, orderId, NOW, HISTORICAL_COMPLETED_AT],
      );
      await upgradeDatabase.client.query(
        `INSERT INTO payments
           (id,public_payment_id,idempotency_key,user_id,purpose,challenge_order_id,asset,
            expected_asset_quantity,status,provider,provider_metadata,created_at,updated_at,version)
         VALUES ($1,$2,$3,$4,'CHALLENGE_PURCHASE',$5,'BTC',0.01,'REFUNDED','TEST','{}',$6,$6,4)`,
        [paymentId, randomUUID(), randomUUID(), userId, orderId, NOW],
      );

      // Preserve this historical paid catalog through 0044. Migration 0045
      // intentionally rejects referenced/custom catalog states; purge tests cover that gate.
      const journal = JSON.parse(
        await readFile(join(migrationsFolder, "meta/_journal.json"), "utf8"),
      ) as { entries: { tag: string }[] };
      const through44 = journal.entries.slice(0, 45);
      await Promise.all(
        through44
          .slice(13)
          .map((entry) =>
            copyFile(
              join(migrationsFolder, `${entry.tag}.sql`),
              join(partialMigrationsFolder, `${entry.tag}.sql`),
            ),
          ),
      );
      await writeFile(
        join(partialMigrationsFolder, "meta/_journal.json"),
        JSON.stringify({ ...journal, entries: through44 }),
      );
      await applyMigrations({
        database: upgradeDatabase.client.db,
        migrationsFolder: partialMigrationsFolder,
      });
      expect(
        (
          await upgradeDatabase.client.query(
            "SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations",
            [],
          )
        ).rows[0]?.["n"],
      ).toBe(45);

      const migrated = await upgradeDatabase.client.query<
        {
          challenge_checkout_id: string;
          challenge_order_id: string;
          challenge_product_id: string;
          completed_at: Date;
          payment_count: number;
          quantity: number;
          status: string;
          total_base_amount: string;
          total_discount_amount: string;
          total_final_amount: string;
          user_id: string;
        } & Record<string, unknown>
      >(
        `SELECT checkout.id AS challenge_checkout_id, orders.id AS challenge_order_id,
                checkout.challenge_product_id, checkout.completed_at, checkout.quantity,
                checkout.status, checkout.total_base_amount,checkout.total_discount_amount,
                checkout.total_final_amount,checkout.user_id,
                (SELECT COUNT(*)::int FROM payments WHERE challenge_checkout_id=checkout.id) AS payment_count
           FROM challenge_checkouts AS checkout
           JOIN challenge_orders AS orders ON orders.checkout_id=checkout.id
          WHERE orders.id=$1`,
        [orderId],
      );
      expect(migrated.rows).toHaveLength(1);
      expect(migrated.rows[0]).toMatchObject({
        challenge_order_id: orderId,
        challenge_product_id: productId,
        completed_at: HISTORICAL_COMPLETED_AT,
        payment_count: 1,
        quantity: 1,
        status: "REFUNDED",
        total_base_amount: "100.00000000",
        total_discount_amount: "20.00000000",
        total_final_amount: "80.00000000",
        user_id: userId,
      });
      const checkoutId = migrated.rows[0]?.challenge_checkout_id;
      const payment = await upgradeDatabase.client.query<
        { challenge_checkout_id: string; expected_asset_quantity: string; id: string } & Record<
          string,
          unknown
        >
      >("SELECT id,challenge_checkout_id,expected_asset_quantity FROM payments WHERE id=$1", [
        paymentId,
      ]);
      const lineage = await upgradeDatabase.client.query<
        { challenge_order_id: string } & Record<string, unknown>
      >("SELECT challenge_order_id FROM challenges WHERE id=$1", [challengeId]);
      const legacyColumn = await upgradeDatabase.client.query<
        { exists: boolean } & Record<string, unknown>
      >(
        `SELECT EXISTS (
           SELECT 1 FROM information_schema.columns
            WHERE table_schema='public' AND table_name='payments' AND column_name='challenge_order_id'
         ) AS exists`,
        [],
      );
      expect(checkoutId).toBeDefined();
      expect(payment.rows).toEqual([
        {
          challenge_checkout_id: checkoutId,
          expected_asset_quantity: "0.010000000000000000",
          id: paymentId,
        },
      ]);
      expect(lineage.rows).toEqual([{ challenge_order_id: orderId }]);
      expect(legacyColumn.rows[0]?.exists).toBe(false);
    } finally {
      if (upgradeDatabase !== undefined) {
        await upgradeDatabase.close();
        await upgradeDatabase.destroy();
      }
      await rm(partialMigrationsFolder, { force: true, recursive: true });
    }
  }, 30_000);
});
