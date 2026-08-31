import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";

const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
const DAY_17_TABLES = [
  "affiliate_attributions",
  "affiliate_codes",
  "affiliate_commissions",
  "affiliate_profiles",
  "coupon_account_sizes",
  "coupon_challenge_types",
  "coupon_redemptions",
  "coupons",
] as const;

describe("Day 17 Commerce promotions migration", () => {
  let testDatabase: IsolatedTestDatabase;

  beforeAll(async () => {
    const config = loadDatabaseToolingConfig();
    testDatabase = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(config),
      migrationsFolder,
    });
  }, 30_000);

  afterAll(async () => {
    if (testDatabase !== undefined) {
      await testDatabase.close();
      await testDatabase.destroy();
    }
  });

  it("creates exactly 13 migrations, 69 application tables, and the eight Day 17 tables", async () => {
    const tables = await testDatabase.client.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
        WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
        ORDER BY table_name`,
      [],
    );
    const migrations = await testDatabase.client.query<{ count: string }>(
      "SELECT COUNT(*) AS count FROM drizzle.__drizzle_migrations",
      [],
    );
    const names = tables.rows.map((row) => row.table_name);
    expect(names).toHaveLength(69);
    expect(migrations.rows[0]?.count).toBe("13");
    expect(
      names.filter((name) => DAY_17_TABLES.includes(name as (typeof DAY_17_TABLES)[number])),
    ).toEqual(DAY_17_TABLES);
  });

  it("uses NO ACTION for every Day 17 foreign key", async () => {
    const foreignKeys = await testDatabase.client.query<
      { delete_action: string; update_action: string } & Record<string, unknown>
    >(
      `SELECT rc.delete_rule AS delete_action, rc.update_rule AS update_action
         FROM information_schema.referential_constraints rc
         JOIN information_schema.table_constraints tc
           ON tc.constraint_schema = rc.constraint_schema
          AND tc.constraint_name = rc.constraint_name
        WHERE tc.table_schema = 'public' AND tc.table_name = ANY($1::text[])`,
      [[...DAY_17_TABLES]],
    );
    expect(foreignKeys.rows).toHaveLength(17);
    expect(
      foreignKeys.rows.every(
        (foreignKey) =>
          foreignKey.delete_action === "NO ACTION" && foreignKey.update_action === "NO ACTION",
      ),
    ).toBe(true);
  });

  it("keeps all Day 17 money and percentage columns at their locked precision", async () => {
    const columns = await testDatabase.client.query<
      {
        table_name: string;
        column_name: string;
        numeric_precision: number;
        numeric_scale: number;
      } & Record<string, unknown>
    >(
      `SELECT table_name, column_name, numeric_precision, numeric_scale
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = ANY($1::text[])
          AND data_type = 'numeric'`,
      [[...DAY_17_TABLES]],
    );
    expect(columns.rows).toHaveLength(12);
    for (const column of columns.rows) {
      const percentage = [
        "commission_override_pct",
        "tier_rate",
        "override_rate_snapshot",
        "applied_rate",
      ].includes(column.column_name);
      expect(column.numeric_precision).toBe(percentage ? 12 : 24);
      expect(column.numeric_scale).toBe(8);
    }
  });

  it("installs the required lookup, history, and ownership indexes", async () => {
    const indexes = await testDatabase.client.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes
        WHERE schemaname = 'public' AND tablename = ANY($1::text[])`,
      [[...DAY_17_TABLES]],
    );
    const names = new Set(indexes.rows.map((row) => row.indexname));
    for (const required of [
      "coupons_code_normalized_unique",
      "coupon_challenge_types_coupon_id_challenge_type_pk",
      "coupon_account_sizes_coupon_id_account_size_pk",
      "coupon_redemptions_challenge_order_id_unique",
      "coupon_redemptions_coupon_user_redeemed_idx",
      "affiliate_profiles_user_id_unique",
      "affiliate_codes_code_normalized_unique",
      "affiliate_attributions_challenge_order_id_unique",
      "affiliate_commissions_attribution_id_unique",
    ]) {
      expect(names.has(required), `${required} is missing`).toBe(true);
    }
  });
});
