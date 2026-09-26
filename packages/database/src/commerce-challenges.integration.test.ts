import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  insertChallengeCheckoutFixture,
  resetDatabaseTables,
} from "./test-utils/index.js";
import type { IsolatedTestDatabase } from "./test-utils/index.js";

const USER_ID = "018f47a4-7f2c-7b10-9f3b-62bba1aa4001";
const MISSING_USER_ID = "018f47a4-7f2c-7b10-9f3b-62bba1aa4099";
const PRODUCT_ID = "018f47a4-7f2c-7b10-9f3b-62bba1aa4101";
const OTHER_PRODUCT_ID = "018f47a4-7f2c-7b10-9f3b-62bba1aa4102";
const MISSING_PRODUCT_ID = "018f47a4-7f2c-7b10-9f3b-62bba1aa4199";
const ORDER_ID = "018f47a4-7f2c-7b10-9f3b-62bba1aa4201";
const OTHER_ORDER_ID = "018f47a4-7f2c-7b10-9f3b-62bba1aa4202";
const MISSING_ORDER_ID = "018f47a4-7f2c-7b10-9f3b-62bba1aa4299";
const CHALLENGE_ID = "018f47a4-7f2c-7b10-9f3b-62bba1aa4301";
const OTHER_CHALLENGE_ID = "018f47a4-7f2c-7b10-9f3b-62bba1aa4302";
const MISSING_CHALLENGE_ID = "018f47a4-7f2c-7b10-9f3b-62bba1aa4399";
const PHASE_ID = "018f47a4-7f2c-7b10-9f3b-62bba1aa4401";
const OTHER_PHASE_ID = "018f47a4-7f2c-7b10-9f3b-62bba1aa4402";
const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));

interface ProductValues {
  id?: string;
  productVersion?: string;
  challengeType?: string;
  accountSize?: string;
  basePrice?: string;
  currency?: string;
  status?: string;
}

interface OrderValues {
  checkoutId?: string | null;
  id?: string;
  publicOrderId?: string;
  userId?: string | null;
  challengeProductId?: string | null;
  productSnapshot?: Readonly<Record<string, unknown>>;
  baseAmount?: string;
  discountAmount?: string;
  finalAmount?: string;
  currency?: string;
  codeApplicationType?: string;
  status?: string;
}

interface ChallengeValues {
  id?: string;
  userId?: string | null;
  challengeOrderId?: string | null;
  challengeType?: string;
  originalAccountSize?: string;
  productVersion?: string;
  currentPhaseNumber?: string;
  status?: string;
}

interface PhaseValues {
  id?: string;
  challengeId?: string | null;
  phaseNumber?: string;
  profitTargetPct?: string;
  status?: string;
}

describe("PostgreSQL commerce and challenge persistence", () => {
  let testDatabase: IsolatedTestDatabase;

  beforeAll(async () => {
    const config = loadDatabaseToolingConfig();
    testDatabase = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(config),
      migrationsFolder,
    });
  }, 30_000);

  afterEach(async () => {
    if (testDatabase !== undefined) {
      await resetDatabaseTables(testDatabase);
    }
  });

  afterAll(async () => {
    if (testDatabase !== undefined) {
      await testDatabase.close();
      await testDatabase.destroy();
    }
  });

  async function insertUser(): Promise<void> {
    await testDatabase.client.query(
      `INSERT INTO users (
         id, display_number, email_normalized, email_original, status, created_at, updated_at
       ) VALUES ($1, 4001, 'day5.trader@example.test', 'day5.trader@example.test',
                 'ACTIVE', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [USER_ID],
    );
  }

  async function insertProduct(values: ProductValues = {}): Promise<void> {
    await testDatabase.client.query(
      `INSERT INTO challenge_products (
         id, product_version, challenge_type, account_size, base_price,
         currency, status, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [
        values.id ?? PRODUCT_ID,
        values.productVersion ?? "1",
        values.challengeType ?? "TWO_STEP",
        values.accountSize ?? "100000.12345678",
        values.basePrice ?? "499.99000000",
        values.currency ?? "USD",
        values.status ?? "ACTIVE",
      ],
    );
  }

  async function insertOrder(values: OrderValues = {}): Promise<void> {
    const snapshot = values.productSnapshot ?? {
      accountSize: "100000.12345678",
      basePrice: "499.99000000",
      challengeType: "TWO_STEP",
      productVersion: 1,
    };
    const checkoutId =
      values.checkoutId === undefined
        ? await insertChallengeCheckoutFixture(testDatabase, {
            userId: USER_ID,
            challengeProductId: PRODUCT_ID,
            productSnapshot: snapshot,
            unitBaseAmount: "499.99000000",
            unitDiscountAmount: "20.12500000",
            unitFinalAmount: "479.86500000",
            status: "AWAITING_PAYMENT",
            createdAt: new Date(),
          })
        : values.checkoutId;

    await testDatabase.client.query(
      `INSERT INTO challenge_orders (
         id, public_order_id, checkout_id, user_id, challenge_product_id, product_snapshot,
         base_amount, discount_amount, final_amount, currency, code_application_type,
         status, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11, $12,
                 CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [
        values.id ?? ORDER_ID,
        values.publicOrderId ?? "ORD-D5-0001",
        checkoutId,
        values.userId === undefined ? USER_ID : values.userId,
        values.challengeProductId === undefined ? PRODUCT_ID : values.challengeProductId,
        JSON.stringify(snapshot),
        values.baseAmount ?? "499.99000000",
        values.discountAmount ?? "20.12500000",
        values.finalAmount ?? "479.86500000",
        values.currency ?? "USD",
        values.codeApplicationType ?? "COUPON",
        values.status ?? "CREATED",
      ],
    );
  }

  async function insertChallenge(values: ChallengeValues = {}): Promise<void> {
    await testDatabase.client.query(
      `INSERT INTO challenges (
         id, user_id, challenge_order_id, challenge_type, original_account_size,
         product_version, current_phase_number, status, created_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CURRENT_TIMESTAMP)`,
      [
        values.id ?? CHALLENGE_ID,
        values.userId === undefined ? USER_ID : values.userId,
        values.challengeOrderId === undefined ? ORDER_ID : values.challengeOrderId,
        values.challengeType ?? "TWO_STEP",
        values.originalAccountSize ?? "100000.12345678",
        values.productVersion ?? "1",
        values.currentPhaseNumber ?? "1",
        values.status ?? "PENDING_ACTIVATION",
      ],
    );
  }

  async function insertPhase(values: PhaseValues = {}): Promise<void> {
    await testDatabase.client.query(
      `INSERT INTO challenge_phases (
         id, challenge_id, phase_number, rule_snapshot, profit_target_pct, status, created_at
       ) VALUES ($1, $2, $3, '{"maximumDailyLossPct":"5.00000000"}'::jsonb,
                 $4, $5, CURRENT_TIMESTAMP)`,
      [
        values.id ?? PHASE_ID,
        values.challengeId === undefined ? CHALLENGE_ID : values.challengeId,
        values.phaseNumber ?? "1",
        values.profitTargetPct ?? "8.12345678",
        values.status ?? "PENDING",
      ],
    );
  }

  async function insertCommerceParents(): Promise<void> {
    await insertUser();
    await insertProduct();
  }

  async function insertChallengeParents(): Promise<void> {
    await insertCommerceParents();
    await insertOrder();
  }

  async function insertPhaseParents(): Promise<void> {
    await insertChallengeParents();
    await insertChallenge();
  }

  it("creates exactly the four Day 5 tables with canonical numeric metadata", async () => {
    const day5Tables = await testDatabase.client.query<{ table_name: string }>(
      `SELECT table_name
         FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_name = ANY($1::text[])
        ORDER BY table_name`,
      [["challenge_products", "challenge_orders", "challenges", "challenge_phases"]],
    );
    expect(day5Tables.rows.map((row) => row.table_name)).toEqual([
      "challenge_orders",
      "challenge_phases",
      "challenge_products",
      "challenges",
    ]);

    const numericColumns = await testDatabase.client.query<{
      table_name: string;
      column_name: string;
      numeric_precision: number;
      numeric_scale: number;
    }>(
      `SELECT table_name, column_name, numeric_precision, numeric_scale
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND (table_name, column_name) IN (
            ('challenge_products', 'account_size'),
            ('challenge_products', 'base_price'),
            ('challenge_orders', 'base_amount'),
            ('challenge_orders', 'discount_amount'),
            ('challenge_orders', 'final_amount'),
            ('challenges', 'original_account_size'),
            ('challenge_phases', 'profit_target_pct')
          )
        ORDER BY table_name, column_name`,
      [],
    );
    expect(numericColumns.rows).toEqual([
      {
        table_name: "challenge_orders",
        column_name: "base_amount",
        numeric_precision: 24,
        numeric_scale: 8,
      },
      {
        table_name: "challenge_orders",
        column_name: "discount_amount",
        numeric_precision: 24,
        numeric_scale: 8,
      },
      {
        table_name: "challenge_orders",
        column_name: "final_amount",
        numeric_precision: 24,
        numeric_scale: 8,
      },
      {
        table_name: "challenge_phases",
        column_name: "profit_target_pct",
        numeric_precision: 12,
        numeric_scale: 8,
      },
      {
        table_name: "challenge_products",
        column_name: "account_size",
        numeric_precision: 24,
        numeric_scale: 8,
      },
      {
        table_name: "challenge_products",
        column_name: "base_price",
        numeric_precision: 24,
        numeric_scale: 8,
      },
      {
        table_name: "challenges",
        column_name: "original_account_size",
        numeric_precision: 24,
        numeric_scale: 8,
      },
    ]);
  });

  it("records all Day 5 foreign keys as required NO ACTION relationships", async () => {
    const foreignKeys = await testDatabase.client.query<{
      constraint_name: string;
      delete_action: string;
      update_action: string;
      is_nullable: string;
    }>(
      `SELECT tc.constraint_name, rc.delete_rule AS delete_action,
              rc.update_rule AS update_action, columns.is_nullable
         FROM information_schema.table_constraints AS tc
         JOIN information_schema.referential_constraints AS rc
           ON rc.constraint_schema = tc.constraint_schema
          AND rc.constraint_name = tc.constraint_name
         JOIN information_schema.key_column_usage AS keys
           ON keys.constraint_schema = tc.constraint_schema
          AND keys.constraint_name = tc.constraint_name
         JOIN information_schema.columns AS columns
           ON columns.table_schema = keys.table_schema
          AND columns.table_name = keys.table_name
          AND columns.column_name = keys.column_name
        WHERE tc.constraint_schema = 'public'
          AND tc.constraint_type = 'FOREIGN KEY'
          AND tc.table_name = ANY($1::text[])
        ORDER BY tc.constraint_name`,
      [["challenge_orders", "challenges", "challenge_phases"]],
    );
    expect(foreignKeys.rows).toEqual([
      {
        constraint_name: "challenge_orders_challenge_product_id_challenge_products_id_fk",
        delete_action: "NO ACTION",
        update_action: "NO ACTION",
        is_nullable: "NO",
      },
      {
        constraint_name: "challenge_orders_checkout_id_challenge_checkouts_id_fk",
        delete_action: "NO ACTION",
        update_action: "NO ACTION",
        is_nullable: "YES",
      },
      {
        constraint_name: "challenge_orders_competition_prize_award_id_fkey",
        delete_action: "NO ACTION",
        update_action: "NO ACTION",
        is_nullable: "YES",
      },
      {
        constraint_name: "challenge_orders_user_id_users_id_fk",
        delete_action: "NO ACTION",
        update_action: "NO ACTION",
        is_nullable: "NO",
      },
      {
        constraint_name: "challenge_phases_challenge_id_challenges_id_fk",
        delete_action: "NO ACTION",
        update_action: "NO ACTION",
        is_nullable: "NO",
      },
      {
        constraint_name: "challenges_challenge_model_id_challenge_models_id_fk",
        delete_action: "NO ACTION",
        update_action: "NO ACTION",
        is_nullable: "YES",
      },
      {
        constraint_name: "challenges_challenge_order_id_challenge_orders_id_fk",
        delete_action: "NO ACTION",
        update_action: "NO ACTION",
        is_nullable: "NO",
      },
      {
        constraint_name: "challenges_challenge_order_item_id_challenge_order_items_id_fk",
        delete_action: "NO ACTION",
        update_action: "NO ACTION",
        is_nullable: "YES",
      },
      {
        constraint_name: "challenges_model_rule_version_id_challenge_model_rule_versions_",
        delete_action: "NO ACTION",
        update_action: "NO ACTION",
        is_nullable: "YES",
      },
      {
        constraint_name: "challenges_user_id_users_id_fk",
        delete_action: "NO ACTION",
        update_action: "NO ACTION",
        is_nullable: "NO",
      },
    ]);
  });

  it("records every canonical ChallengeOrder money CHECK constraint", async () => {
    const moneyChecks = await testDatabase.client.query<{
      constraint_name: string;
      normalized_definition: string;
    }>(
      `SELECT constraint_row.conname AS constraint_name,
              replace(
                regexp_replace(
                  pg_get_constraintdef(constraint_row.oid, true),
                  '[[:space:]()]',
                  '',
                  'g'
                ),
                '::numeric',
                ''
              ) AS normalized_definition
         FROM pg_constraint AS constraint_row
         JOIN pg_class AS table_row ON table_row.oid = constraint_row.conrelid
         JOIN pg_namespace AS namespace_row ON namespace_row.oid = table_row.relnamespace
        WHERE namespace_row.nspname = 'public'
          AND table_row.relname = 'challenge_orders'
          AND constraint_row.contype = 'c'
          AND constraint_row.conname = ANY($1::text[])
        ORDER BY constraint_row.conname`,
      [
        [
          "challenge_orders_amount_equation_check",
          "challenge_orders_base_amount_check",
          "challenge_orders_discount_amount_check",
          "challenge_orders_discount_not_above_base_check",
          "challenge_orders_final_amount_check",
        ],
      ],
    );

    expect(moneyChecks.rows).toEqual([
      {
        constraint_name: "challenge_orders_amount_equation_check",
        normalized_definition: "CHECKfinal_amount=base_amount-discount_amount",
      },
      {
        constraint_name: "challenge_orders_base_amount_check",
        normalized_definition: "CHECKbase_amount>=0",
      },
      {
        constraint_name: "challenge_orders_discount_amount_check",
        normalized_definition: "CHECKdiscount_amount>=0",
      },
      {
        constraint_name: "challenge_orders_discount_not_above_base_check",
        normalized_definition: "CHECKdiscount_amount<=base_amount",
      },
      {
        constraint_name: "challenge_orders_final_amount_check",
        normalized_definition: "CHECKfinal_amount>=0",
      },
    ]);
  });

  it("persists exact product decimals and enforces every product constraint", async () => {
    await insertProduct();
    const saved = await testDatabase.client.query<{
      account_size: string;
      base_price: string;
    }>("SELECT account_size, base_price FROM challenge_products WHERE id = $1", [PRODUCT_ID]);
    expect(saved.rows[0]).toEqual({
      account_size: "100000.12345678",
      base_price: "499.99000000",
    });

    const invalidProducts: ProductValues[] = [
      { id: OTHER_PRODUCT_ID, challengeType: "FOUR_STEP" },
      { id: OTHER_PRODUCT_ID, status: "ARCHIVED" },
      { id: OTHER_PRODUCT_ID, currency: "EUR" },
      { id: OTHER_PRODUCT_ID, accountSize: "0.00000000" },
      { id: OTHER_PRODUCT_ID, basePrice: "-0.00000001" },
      { id: OTHER_PRODUCT_ID, productVersion: "0" },
    ];
    for (const invalidProduct of invalidProducts) {
      await expect(insertProduct(invalidProduct)).rejects.toMatchObject({ code: "23514" });
    }
    await expect(insertProduct({ id: OTHER_PRODUCT_ID })).resolves.toBeUndefined();
  });

  it("persists exact order money, applies defaults, and keeps product snapshots immutable", async () => {
    await insertCommerceParents();
    const snapshot = {
      accountSize: "100000.12345678",
      basePrice: "499.99000000",
      challengeType: "TWO_STEP",
      productVersion: 1,
    };
    const checkoutId = await insertChallengeCheckoutFixture(testDatabase, {
      userId: USER_ID,
      challengeProductId: PRODUCT_ID,
      productSnapshot: snapshot,
      unitBaseAmount: "499.99000000",
      unitFinalAmount: "499.99000000",
      status: "AWAITING_PAYMENT",
      createdAt: new Date(),
    });
    await testDatabase.client.query(
      `INSERT INTO challenge_orders (
         id, public_order_id, checkout_id, user_id, challenge_product_id, product_snapshot,
         base_amount, final_amount, currency, code_application_type, status, created_at, updated_at
       ) VALUES ($1, 'ORD-D5-DEFAULT', $2, $3, $4, $5::jsonb, $6, $6, 'USD', 'NONE',
                 'CREATED', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [ORDER_ID, checkoutId, USER_ID, PRODUCT_ID, JSON.stringify(snapshot), "499.99000000"],
    );
    const saved = await testDatabase.client.query<{
      base_amount: string;
      discount_amount: string;
      final_amount: string;
      product_snapshot: Record<string, unknown>;
      version: string;
    }>(
      `SELECT base_amount, discount_amount, final_amount, product_snapshot, version
         FROM challenge_orders WHERE id = $1`,
      [ORDER_ID],
    );
    expect(saved.rows[0]).toEqual({
      base_amount: "499.99000000",
      discount_amount: "0.00000000",
      final_amount: "499.99000000",
      product_snapshot: snapshot,
      version: "0",
    });

    await testDatabase.client.query(
      `UPDATE challenge_products
          SET account_size = '200000.00000000', base_price = '799.00000000',
              status = 'RETIRED', updated_at = CURRENT_TIMESTAMP
        WHERE id = $1`,
      [PRODUCT_ID],
    );
    const afterProductUpdate = await testDatabase.client.query<{
      product_snapshot: Record<string, unknown>;
    }>("SELECT product_snapshot FROM challenge_orders WHERE id = $1", [ORDER_ID]);
    expect(afterProductUpdate.rows[0]?.product_snapshot).toEqual(snapshot);
  });

  it("enforces order FKs, NO ACTION, status, code, currency, money, and public ID uniqueness", async () => {
    await insertCommerceParents();
    await expect(insertOrder({ userId: MISSING_USER_ID })).rejects.toMatchObject({ code: "23503" });
    await expect(insertOrder({ challengeProductId: MISSING_PRODUCT_ID })).rejects.toMatchObject({
      code: "23503",
    });
    await expect(insertOrder({ userId: null })).rejects.toMatchObject({ code: "23502" });
    await expect(insertOrder({ challengeProductId: null })).rejects.toMatchObject({
      code: "23502",
    });
    await expect(insertOrder({ checkoutId: MISSING_ORDER_ID })).rejects.toMatchObject({
      code: "23503",
    });
    await expect(insertOrder({ checkoutId: null })).rejects.toMatchObject({
      code: "23514",
      constraint: "challenge_orders_source_relation_check",
    });

    const invalidOrders: OrderValues[] = [
      { status: "FREE_COMPLETED" },
      { codeApplicationType: "PROMOTION" },
      { currency: "EUR" },
      { baseAmount: "-1.00000000", discountAmount: "0.00000000", finalAmount: "-1.00000000" },
      { baseAmount: "10.00000000", discountAmount: "-1.00000000", finalAmount: "11.00000000" },
      { baseAmount: "0.00000000", discountAmount: "0.00000000", finalAmount: "-1.00000000" },
      { baseAmount: "10.00000000", discountAmount: "11.00000000", finalAmount: "0.00000000" },
      { baseAmount: "10.00000000", discountAmount: "2.00000000", finalAmount: "9.00000000" },
    ];
    for (const invalidOrder of invalidOrders) {
      await expect(insertOrder(invalidOrder)).rejects.toMatchObject({ code: "23514" });
    }

    await insertOrder();
    await expect(
      insertOrder({ id: OTHER_ORDER_ID, publicOrderId: "ORD-D5-0001" }),
    ).rejects.toMatchObject({ code: "23505" });
    await expect(
      testDatabase.client.query("DELETE FROM users WHERE id = $1", [USER_ID]),
    ).rejects.toMatchObject({ code: "23503" });
    await expect(
      testDatabase.client.query("DELETE FROM challenge_products WHERE id = $1", [PRODUCT_ID]),
    ).rejects.toMatchObject({ code: "23503" });
  });

  it("enforces challenge relationships, vocabulary, ranges, uniqueness, and NO ACTION", async () => {
    await insertChallengeParents();
    await insertOrder({ id: OTHER_ORDER_ID, publicOrderId: "ORD-D5-0002" });

    await expect(
      insertChallenge({
        id: OTHER_CHALLENGE_ID,
        userId: MISSING_USER_ID,
        challengeOrderId: OTHER_ORDER_ID,
      }),
    ).rejects.toMatchObject({ code: "23503" });
    await expect(
      insertChallenge({ id: OTHER_CHALLENGE_ID, challengeOrderId: MISSING_ORDER_ID }),
    ).rejects.toMatchObject({ code: "23503" });
    await expect(
      insertChallenge({ id: OTHER_CHALLENGE_ID, userId: null, challengeOrderId: OTHER_ORDER_ID }),
    ).rejects.toMatchObject({ code: "23502" });
    await expect(
      insertChallenge({ id: OTHER_CHALLENGE_ID, challengeOrderId: null }),
    ).rejects.toMatchObject({ code: "23502" });

    const invalidChallenges: ChallengeValues[] = [
      { id: OTHER_CHALLENGE_ID, challengeOrderId: OTHER_ORDER_ID, status: "PAYMENT_PENDING" },
      { id: OTHER_CHALLENGE_ID, challengeOrderId: OTHER_ORDER_ID, challengeType: "FOUR_STEP" },
      { id: OTHER_CHALLENGE_ID, challengeOrderId: OTHER_ORDER_ID, productVersion: "0" },
      { id: OTHER_CHALLENGE_ID, challengeOrderId: OTHER_ORDER_ID, currentPhaseNumber: "0" },
      { id: OTHER_CHALLENGE_ID, challengeOrderId: OTHER_ORDER_ID, currentPhaseNumber: "4" },
    ];
    for (const invalidChallenge of invalidChallenges) {
      await expect(insertChallenge(invalidChallenge)).rejects.toMatchObject({ code: "23514" });
    }

    await insertChallenge();
    const saved = await testDatabase.client.query<{
      original_account_size: string;
      version: string;
    }>("SELECT original_account_size, version FROM challenges WHERE id = $1", [CHALLENGE_ID]);
    expect(saved.rows[0]).toEqual({ original_account_size: "100000.12345678", version: "0" });
    await expect(
      insertChallenge({ id: OTHER_CHALLENGE_ID, challengeOrderId: ORDER_ID }),
    ).rejects.toMatchObject({ code: "23505" });
    await expect(
      testDatabase.client.query("DELETE FROM challenge_orders WHERE id = $1", [ORDER_ID]),
    ).rejects.toMatchObject({ code: "23503" });
    await expect(
      testDatabase.client.query("DELETE FROM users WHERE id = $1", [USER_ID]),
    ).rejects.toMatchObject({ code: "23503" });
  });

  it("enforces phase relationship, vocabulary, range, uniqueness, precision, and NO ACTION", async () => {
    await insertPhaseParents();
    await expect(insertPhase({ challengeId: MISSING_CHALLENGE_ID })).rejects.toMatchObject({
      code: "23503",
    });
    await expect(insertPhase({ challengeId: null })).rejects.toMatchObject({ code: "23502" });
    await expect(
      insertPhase({ id: OTHER_PHASE_ID, phaseNumber: "2", status: "PAYMENT_PENDING" }),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      insertPhase({ id: OTHER_PHASE_ID, phaseNumber: "2", status: "RESET" }),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(insertPhase({ id: OTHER_PHASE_ID, phaseNumber: "0" })).rejects.toMatchObject({
      code: "23514",
    });
    await expect(insertPhase({ id: OTHER_PHASE_ID, phaseNumber: "4" })).rejects.toMatchObject({
      code: "23514",
    });

    await insertPhase();
    const saved = await testDatabase.client.query<{ profit_target_pct: string }>(
      "SELECT profit_target_pct FROM challenge_phases WHERE id = $1",
      [PHASE_ID],
    );
    expect(saved.rows[0]?.profit_target_pct).toBe("8.12345678");
    await expect(insertPhase({ id: OTHER_PHASE_ID })).rejects.toMatchObject({ code: "23505" });
    await expect(
      testDatabase.client.query("DELETE FROM challenges WHERE id = $1", [CHALLENGE_ID]),
    ).rejects.toMatchObject({ code: "23503" });
  });

  it("installs the two explicitly documented Day 5 indexes", async () => {
    const indexes = await testDatabase.client.query<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef
         FROM pg_indexes
        WHERE schemaname = 'public'
          AND indexname = ANY($1::text[])
        ORDER BY indexname`,
      [["challenge_phases_challenge_phase_idx", "challenges_user_status_idx"]],
    );
    expect(indexes.rows).toEqual([
      {
        indexname: "challenge_phases_challenge_phase_idx",
        indexdef:
          "CREATE INDEX challenge_phases_challenge_phase_idx ON public.challenge_phases USING btree (challenge_id, phase_number)",
      },
      {
        indexname: "challenges_user_status_idx",
        indexdef:
          "CREATE INDEX challenges_user_status_idx ON public.challenges USING btree (user_id, status)",
      },
    ]);
  });
});
