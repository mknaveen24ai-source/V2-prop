import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { describe, expect, it } from "vitest";
import { applyMigrations } from "./migrations/migrate.js";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  insertChallengeCheckoutFixture,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";

const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
const NOW = new Date("2026-09-13T12:00:00.000Z");

async function createPre0019MigrationsFolder(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "propfirm-pre-0019-"));
  const metaFolder = join(folder, "meta");
  await mkdir(metaFolder);
  const journal = JSON.parse(
    await readFile(join(migrationsFolder, "meta", "_journal.json"), "utf8"),
  ) as {
    readonly entries: readonly { readonly tag: string }[];
  };
  const entries = journal.entries.slice(0, 19);
  await writeFile(
    join(metaFolder, "_journal.json"),
    `${JSON.stringify({ ...journal, entries }, null, 2)}\n`,
  );
  await Promise.all(
    entries.map((entry) =>
      copyFile(join(migrationsFolder, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`)),
    ),
  );
  return folder;
}

describe("payment review nullable evidence migration", () => {
  it("preserves historical quantity evidence through 0044 and accepts intentional null evidence", async () => {
    const pre0019Folder = await createPre0019MigrationsFolder();
    let database: IsolatedTestDatabase | undefined;
    try {
      const config = loadDatabaseToolingConfig();
      database = await createIsolatedTestDatabase({
        authorization: authorizeDestructiveTestDatabase(config),
        migrationsFolder: pre0019Folder,
      });
      const userId = randomUUID();
      const adminId = randomUUID();
      const productId = randomUUID();
      const paymentId = randomUUID();
      const historicalReviewId = randomUUID();
      await database.client.query(
        `INSERT INTO users
           (id,display_number,email_normalized,email_original,status,created_at,updated_at)
         VALUES ($1,370019,$2,$2,'ACTIVE',$3,$3)`,
        [userId, `${userId}@example.test`, NOW],
      );
      await database.client.query(
        `INSERT INTO admin_identities
           (id,email_normalized,email_original,display_name,role,status,created_at,updated_at)
         VALUES ($1,$2,$2,'Migration Admin','SUPER_ADMIN','ACTIVE',$3,$3)`,
        [adminId, `${adminId}@example.test`, NOW],
      );
      await database.client.query(
        `INSERT INTO challenge_products
           (id,product_version,challenge_type,account_size,base_price,currency,status,
            created_at,updated_at)
         VALUES ($1,1,'ONE_STEP',16000,16,'USD','ACTIVE',$2,$2)`,
        [productId, NOW],
      );
      const checkoutId = await insertChallengeCheckoutFixture(database, {
        userId,
        challengeProductId: productId,
        productSnapshot: { schemaVersion: 1 },
        unitBaseAmount: "16.00000000",
        unitFinalAmount: "16.00000000",
        status: "AWAITING_PAYMENT",
        createdAt: NOW,
      });
      await database.client.query(
        `INSERT INTO payments
           (id,public_payment_id,idempotency_key,user_id,purpose,challenge_checkout_id,asset,
            network,status,provider,provider_reference,provider_metadata,created_at,updated_at,version)
         VALUES ($1,$2,$3,$4,'CHALLENGE_PURCHASE',$5,'BTC','BITCOIN_MAINNET',
                 'MISMATCH_REVIEW','BTCPAY_SERVER',$6,'{}',$7,$7,0)`,
        [paymentId, randomUUID(), randomUUID(), userId, checkoutId, randomUUID(), NOW],
      );
      await database.client.query(
        `INSERT INTO payment_mismatch_reviews
           (id,payment_id,admin_id,decision,reason,expected_asset_quantity,
            received_asset_quantity,asset,network,created_at)
         VALUES ($1,$2,$3,'REJECTED','Historical evidence',0.002,0.001,
                 'BTC','BITCOIN_MAINNET',$4)`,
        [historicalReviewId, paymentId, adminId, NOW],
      );

      // This populated historical catalog is retained through 0044. Migration 0045
      // must reject referenced/custom catalog states, as covered by the purge tests.
      const journal = JSON.parse(
        await readFile(join(migrationsFolder, "meta/_journal.json"), "utf8"),
      ) as { entries: { tag: string }[] };
      const through44 = journal.entries.slice(0, 45);
      await Promise.all(
        through44
          .slice(19)
          .map((entry) =>
            copyFile(
              join(migrationsFolder, `${entry.tag}.sql`),
              join(pre0019Folder, `${entry.tag}.sql`),
            ),
          ),
      );
      await writeFile(
        join(pre0019Folder, "meta/_journal.json"),
        JSON.stringify({ ...journal, entries: through44 }),
      );
      await applyMigrations({ database: database.client.db, migrationsFolder: pre0019Folder });
      expect(
        (
          await database.client.query(
            "SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations",
            [],
          )
        ).rows[0]?.["n"],
      ).toBe(45);

      const historical = await database.client.query<{
        expected_asset_quantity: string | null;
        received_asset_quantity: string | null;
      }>(
        `SELECT expected_asset_quantity,received_asset_quantity
           FROM payment_mismatch_reviews WHERE id=$1`,
        [historicalReviewId],
      );
      expect(historical.rows).toEqual([
        {
          expected_asset_quantity: "0.002000000000000000",
          received_asset_quantity: "0.001000000000000000",
        },
      ]);

      const columns = await database.client.query<{
        column_name: string;
        is_nullable: "NO" | "YES";
      }>(
        `SELECT column_name,is_nullable FROM information_schema.columns
          WHERE table_schema='public' AND table_name='payment_mismatch_reviews'
            AND column_name IN ('expected_asset_quantity','received_asset_quantity')
          ORDER BY column_name`,
        [],
      );
      expect(columns.rows).toEqual([
        { column_name: "expected_asset_quantity", is_nullable: "YES" },
        { column_name: "received_asset_quantity", is_nullable: "YES" },
      ]);

      const nullableReviewId = randomUUID();
      await database.client.query(
        `INSERT INTO payment_mismatch_reviews
           (id,payment_id,admin_id,decision,reason,expected_asset_quantity,
            received_asset_quantity,asset,network,created_at)
         VALUES ($1,$2,$3,'REJECTED','Unavailable evidence',NULL,NULL,
                 'BTC','BITCOIN_MAINNET',$4)`,
        [nullableReviewId, paymentId, adminId, NOW],
      );
      const nullable = await database.client.query<{
        expected_asset_quantity: string | null;
        received_asset_quantity: string | null;
      }>(
        `SELECT expected_asset_quantity,received_asset_quantity
           FROM payment_mismatch_reviews WHERE id=$1`,
        [nullableReviewId],
      );
      expect(nullable.rows).toEqual([
        { expected_asset_quantity: null, received_asset_quantity: null },
      ]);
    } finally {
      if (database !== undefined) {
        await database.close();
        await database.destroy();
      }
      await rm(pre0019Folder, { force: true, recursive: true });
    }
  }, 30_000);
});
