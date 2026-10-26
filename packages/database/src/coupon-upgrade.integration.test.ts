import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { applyMigrations } from "./migrations/migrate.js";
import {
  authorizeDestructiveTestDatabase,
  insertChallengeCheckoutFixture,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";
const folder = fileURLToPath(new URL("./migrations", import.meta.url));
describe("COUPON001 forward upgrade", () => {
  it("upgrades populated 0041 twice, preserving legacy coupon terms and usage without inventing grants", async () => {
    const temporary = await mkdtemp(join(tmpdir(), "coupon001-pre42-"));
    let db: IsolatedTestDatabase | undefined;
    try {
      const journal = JSON.parse(await readFile(join(folder, "meta/_journal.json"), "utf8")) as {
        entries: { tag: string }[];
      };
      await mkdir(join(temporary, "meta"));
      const entries = journal.entries.slice(0, 42);
      await writeFile(
        join(temporary, "meta/_journal.json"),
        JSON.stringify({ ...journal, entries }),
      );
      await Promise.all(
        entries.map((e) => copyFile(join(folder, `${e.tag}.sql`), join(temporary, `${e.tag}.sql`))),
      );
      db = await createIsolatedTestDatabase({
        authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
        migrationsFolder: temporary,
      });
      const admin = randomUUID(),
        coupon = randomUUID(),
        at = new Date("2026-10-16T12:00Z");
      await db.client.query(
        `INSERT INTO admin_identities(id,email_normalized,email_original,display_name,role,status,created_at,updated_at) VALUES($1,$2,$2,'Synthetic migration fixture','SUPER_ADMIN','ACTIVE',$3,$3)`,
        [admin, `${admin}@migration.test`, at],
      );
      await db.client.query(
        `INSERT INTO coupons(id,code_normalized,code_display,discount_type,discount_value,active,global_usage_limit,usage_count,reuse_policy,created_by_admin_id,created_at,updated_at) VALUES($1,'LEGACY001','Legacy001','PERCENTAGE',100,true,10,3,'REUSABLE',$2,$3,$3)`,
        [coupon, admin, at],
      );
      const customer = randomUUID(),
        order = randomUUID(),
        redemption = randomUUID();
      await db.client.query(
        "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,987654,$2,$2,'ACTIVE',$3,$3)",
        [customer, `${customer}@migration.test`, at],
      );
      // This database is at 0041, before migration 0057 renames the brand: match the model by its
      // stable suffix rather than by the code the applied migrations gave it.
      const products = await db.client.query<{ id: string }>(
        `SELECT product.id
           FROM challenge_products product
           JOIN challenge_models model ON model.id=product.model_id
          WHERE product.id=md5('P0-BIZ-001-WEEKLY-10000')::uuid
            AND product.billing_kind='WEEKLY' AND product.status='ACTIVE'
            AND product.challenge_type='ONE_STEP' AND product.account_size=10000
            AND product.base_price=9 AND product.currency='USD'
            AND model.model_code LIKE '%\\_ONE\\_STEP' AND model.status='ACTIVE'`,
        [],
      );
      expect(products.rows).toHaveLength(1);
      const product = products.rows[0]!.id;
      const checkout = await insertChallengeCheckoutFixture(db, {
        userId: customer,
        challengeProductId: product,
        productSnapshot: { legacy: true },
        unitBaseAmount: "9",
        unitDiscountAmount: "9",
        unitFinalAmount: "0",
        codeApplicationType: "COUPON",
        createdAt: at,
      });
      await db.client.query(
        "INSERT INTO challenge_orders(id,public_order_id,checkout_id,user_id,challenge_product_id,product_snapshot,base_amount,discount_amount,final_amount,currency,code_application_type,status,created_at,updated_at) VALUES($1::uuid,$1::text,$2,$3,$4,'{}',9,9,0,'USD','COUPON','AWAITING_PAYMENT',$5,$5)",
        [order, checkout, customer, product, at],
      );
      await db.client.query(
        "INSERT INTO coupon_redemptions(id,coupon_id,user_id,challenge_order_id,base_amount,discount_amount,final_amount,coupon_snapshot,redeemed_at) VALUES($1,$2,$3,$4,9,9,0,$5::jsonb,$6)",
        [
          redemption,
          coupon,
          customer,
          order,
          JSON.stringify({ legacy: true, originalDuration: 3 }),
          at,
        ],
      );
      const historical = (
        await db.client.query("SELECT * FROM coupon_redemptions WHERE id=$1", [redemption])
      ).rows[0];
      const before = (await db.client.query("SELECT * FROM coupons WHERE id=$1", [coupon]))
        .rows[0]!;
      await applyMigrations({ database: db.client.db, migrationsFolder: folder });
      await applyMigrations({ database: db.client.db, migrationsFolder: folder });
      const after = (await db.client.query("SELECT * FROM coupons WHERE id=$1", [coupon])).rows[0]!;
      for (const [key, value] of Object.entries(before)) expect(after[key]).toEqual(value);
      expect(after["terms"]).toBeNull();
      expect(after["weekly_period_start"]).toBeNull();
      expect(
        (await db.client.query("SELECT * FROM coupon_redemptions WHERE id=$1", [redemption]))
          .rows[0],
      ).toEqual(historical);
      await expect(
        db.client.query("DELETE FROM coupon_redemptions WHERE id=$1", [redemption]),
      ).rejects.toThrow("BILLING_EVIDENCE_IMMUTABLE");
      expect(
        (await db.client.query("SELECT count(*) n FROM coupon_grants", [])).rows[0]!["n"],
      ).toBe("0");
      expect(
        (await db.client.query("SELECT count(*) n FROM drizzle.__drizzle_migrations", [])).rows[0]![
          "n"
        ],
      ).toBe("58");
    } finally {
      if (db) {
        await db.close();
        await db.destroy();
      }
      await rm(temporary, { recursive: true, force: true });
    }
  }, 30000);
});
