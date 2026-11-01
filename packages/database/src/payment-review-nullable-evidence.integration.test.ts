import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  insertChallengeCheckoutFixture,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";

const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
const NOW = new Date("2026-09-13T12:00:00.000Z");

describe("payment review nullable evidence", () => {
  let database: IsolatedTestDatabase;

  beforeAll(async () => {
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
  }, 30_000);

  afterAll(async () => {
    if (database !== undefined) {
      await database.close();
      await database.destroy();
    }
  });

  it("stores exact asset quantities and accepts intentionally unavailable (null) evidence", async () => {
    const userId = randomUUID();
    const adminId = randomUUID();
    const paymentId = randomUUID();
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
    // Weekly checkouts cannot carry a challenge-purchase payment, so the payment under review is
    // attached to a synthetic RETIRED one-time product bound to the model's superseded rule.
    const productId = randomUUID();
    await database.client.query(
      `INSERT INTO challenge_products
         (id,product_version,challenge_type,account_size,base_price,currency,status,
          created_at,updated_at,model_id,model_rule_version_id,billing_kind)
       SELECT $1,2,'ONE_STEP',10000,20,'USD','RETIRED',$2,$2,m.id,v.id,'ONE_TIME'
         FROM challenge_models m JOIN challenge_model_rule_versions v ON v.model_id=m.id
        WHERE m.model_code='PROP_VENTURAS_ONE_STEP' AND v.rule_version=2`,
      [productId, NOW],
    );
    const checkoutId = await insertChallengeCheckoutFixture(database, {
      userId,
      challengeProductId: productId,
      productSnapshot: { schemaVersion: 1 },
      unitBaseAmount: "20.00000000",
      unitFinalAmount: "20.00000000",
      status: "AWAITING_PAYMENT",
      createdAt: NOW,
    });
    await database.client.query(
      `INSERT INTO payments
         (id,public_payment_id,idempotency_key,user_id,purpose,challenge_checkout_id,asset,
          network,status,provider,provider_reference,provider_metadata,created_at,updated_at,version)
       VALUES ($1,$2,$3,$4,'CHALLENGE_PURCHASE',$5,'BTC','BITCOIN_MAINNET',
               'MISMATCH_REVIEW','PLISIO',$6,'{}',$7,$7,0)`,
      [paymentId, randomUUID(), randomUUID(), userId, checkoutId, randomUUID(), NOW],
    );

    const quantifiedReviewId = randomUUID();
    await database.client.query(
      `INSERT INTO payment_mismatch_reviews
         (id,payment_id,admin_id,decision,reason,expected_asset_quantity,
          received_asset_quantity,asset,network,created_at)
       VALUES ($1,$2,$3,'REJECTED','Quantified evidence',0.002,0.001,
               'BTC','BITCOIN_MAINNET',$4)`,
      [quantifiedReviewId, paymentId, adminId, NOW],
    );
    expect(
      (
        await database.client.query(
          `SELECT expected_asset_quantity,received_asset_quantity
             FROM payment_mismatch_reviews WHERE id=$1`,
          [quantifiedReviewId],
        )
      ).rows,
    ).toEqual([
      {
        expected_asset_quantity: "0.002000000000000000",
        received_asset_quantity: "0.001000000000000000",
      },
    ]);

    expect(
      (
        await database.client.query(
          `SELECT column_name,is_nullable FROM information_schema.columns
            WHERE table_schema='public' AND table_name='payment_mismatch_reviews'
              AND column_name IN ('expected_asset_quantity','received_asset_quantity')
            ORDER BY column_name`,
          [],
        )
      ).rows,
    ).toEqual([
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
    expect(
      (
        await database.client.query(
          `SELECT expected_asset_quantity,received_asset_quantity
             FROM payment_mismatch_reviews WHERE id=$1`,
          [nullableReviewId],
        )
      ).rows,
    ).toEqual([{ expected_asset_quantity: null, received_asset_quantity: null }]);
  }, 30_000);
});
