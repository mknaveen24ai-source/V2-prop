import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  insertChallengeCheckoutFixture,
  resetDatabaseTables,
} from "./test-utils/index.js";
import type { IsolatedTestDatabase } from "./test-utils/index.js";

const CREATED_AT = "2026-08-30T10:00:00.000Z";
const USER_ID = testId(1);
const PRODUCT_ID = testId(2);
const ORDER_ID = testId(3);
const CHALLENGE_ID = testId(4);
const PHASE_ID = testId(5);
const ACCOUNT_ID = testId(6);
const ATTEMPT_ID = testId(7);
const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));

function testId(sequence: number): string {
  return `018f47a4-7f2c-7b10-9f3b-${sequence.toString(16).padStart(12, "0")}`;
}

describe("PostgreSQL Day 14 challenge review-request evidence", () => {
  let testDatabase: IsolatedTestDatabase;

  beforeAll(async () => {
    const config = loadDatabaseToolingConfig();
    testDatabase = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(config),
      migrationsFolder,
    });
  }, 30_000);

  beforeEach(async () => {
    await testDatabase.client.query(
      `INSERT INTO users
         (id, display_number, email_normalized, email_original, status, created_at, updated_at)
       VALUES ($1, 140001, 'day14-user@example.test', 'Day14-User@Example.test',
               'ACTIVE', $2, $2)`,
      [USER_ID, CREATED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO challenge_products
         (id, product_version, challenge_type, account_size, base_price, currency, status,
          created_at, updated_at)
       VALUES ($1, 1, 'ONE_STEP', '10000.00000000', '100.00000000', 'USD', 'ACTIVE',
               $2, $2)`,
      [PRODUCT_ID, CREATED_AT],
    );
    const checkoutId = await insertChallengeCheckoutFixture(testDatabase, {
      userId: USER_ID,
      challengeProductId: PRODUCT_ID,
      productSnapshot: { version: 1 },
      unitBaseAmount: "100.00000000",
      unitFinalAmount: "100.00000000",
      createdAt: CREATED_AT,
    });
    await testDatabase.client.query(
      `INSERT INTO challenge_orders
         (id, public_order_id, checkout_id, user_id, challenge_product_id, product_snapshot, base_amount,
          final_amount, currency, code_application_type, status, created_at, updated_at)
       VALUES ($1, 'PF-D14-ORDER', $2, $3, $4, '{"version":1}'::jsonb, '100.00000000',
               '100.00000000', 'USD', 'NONE', 'COMPLETED', $5, $5)`,
      [ORDER_ID, checkoutId, USER_ID, PRODUCT_ID, CREATED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO challenges
         (id, user_id, challenge_order_id, challenge_type, original_account_size,
          product_version, current_phase_number, status, created_at)
       VALUES ($1, $2, $3, 'ONE_STEP', '10000.00000000', 1, 1,
               'PENDING_ADMIN_REVIEW', $4)`,
      [CHALLENGE_ID, USER_ID, ORDER_ID, CREATED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO challenge_phases
         (id, challenge_id, phase_number, rule_snapshot, profit_target_pct, status, created_at)
       VALUES ($1, $2, 1, '{"version":1}'::jsonb, '15.00000000',
               'PENDING_ADMIN_REVIEW', $3)`,
      [PHASE_ID, CHALLENGE_ID, CREATED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO trading_accounts
         (id, user_id, public_account_id, purpose, currency, starting_balance, balance,
          equity_snapshot, floating_pnl_snapshot, realized_pnl_snapshot, status, rule_snapshot,
          rule_snapshot_version, created_at, updated_at)
       VALUES ($1, $2, '1S140001', 'CHALLENGE', 'USD', '10000.00000000', '11000.00000000',
               '11000.00000000', '0.00000000', '1000.00000000', 'LOCKED',
               '{"version":1}'::jsonb, 1, $3, $3)`,
      [ACCOUNT_ID, USER_ID, CREATED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO challenge_phase_attempts
         (id, challenge_phase_id, attempt_number, trading_account_id, public_account_id,
          base_public_number, started_at, deadline_at, status, created_at)
       VALUES ($1, $2, 1, $3, '1S140001', 140001, $4,
               '2026-09-29T10:00:00.000Z', 'PENDING_ADMIN_REVIEW', $4)`,
      [ATTEMPT_ID, PHASE_ID, ACCOUNT_ID, CREATED_AT],
    );
  });

  afterEach(async () => {
    if (testDatabase !== undefined) await resetDatabaseTables(testDatabase);
  });

  afterAll(async () => {
    if (testDatabase !== undefined) {
      await testDatabase.close();
      await testDatabase.destroy();
    }
  }, 30_000);

  it("retains the Day 14 table within 49 migrations and 144 application tables", async () => {
    const tables = await testDatabase.client.query<{ count: string }>(
      `SELECT COUNT(*) AS count
         FROM information_schema.tables
        WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
      [],
    );
    const migrations = await testDatabase.client.query<{ count: string }>(
      "SELECT COUNT(*) AS count FROM drizzle.__drizzle_migrations",
      [],
    );
    expect(tables.rows[0]?.count).toBe("144");
    expect(migrations.rows[0]?.count).toBe("49");
  });

  it("has the exact three columns with JSONB/TIMESTAMPTZ, NOT NULL, and no defaults", async () => {
    const columns = await testDatabase.client.query<{
      column_default: string | null;
      column_name: string;
      is_nullable: string;
      udt_name: string;
    }>(
      `SELECT column_name, udt_name, is_nullable, column_default
         FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'challenge_review_requests'
        ORDER BY ordinal_position`,
      [],
    );
    expect(columns.rows).toEqual([
      {
        column_name: "challenge_phase_attempt_id",
        udt_name: "uuid",
        is_nullable: "NO",
        column_default: null,
      },
      {
        column_name: "eligibility_snapshot",
        udt_name: "jsonb",
        is_nullable: "NO",
        column_default: null,
      },
      {
        column_name: "requested_at",
        udt_name: "timestamptz",
        is_nullable: "NO",
        column_default: null,
      },
    ]);
  });

  it("uses attempt identity as PK/FK with NO ACTION and exactly one physical PK index", async () => {
    const constraints = await testDatabase.client.query<{
      confdeltype: string | null;
      confupdtype: string | null;
      contype: string;
    }>(
      `SELECT contype, confdeltype::text, confupdtype::text
         FROM pg_constraint
        WHERE conrelid = 'challenge_review_requests'::regclass
        ORDER BY contype`,
      [],
    );
    const indexes = await testDatabase.client.query<{ indexname: string }>(
      `SELECT indexname
         FROM pg_indexes
        WHERE schemaname = 'public' AND tablename = 'challenge_review_requests'`,
      [],
    );
    expect(constraints.rows).toEqual([
      { contype: "f", confdeltype: "a", confupdtype: "a" },
      { contype: "p", confdeltype: " ", confupdtype: " " },
    ]);
    expect(indexes.rows).toEqual([{ indexname: "challenge_review_requests_pkey" }]);
  });

  it("enforces one immutable request identity per attempt", async () => {
    const snapshot = { targetReached: true, consistencyPct: "18.5" };
    await testDatabase.client.query(
      `INSERT INTO challenge_review_requests
         (challenge_phase_attempt_id, eligibility_snapshot, requested_at)
       VALUES ($1, $2::jsonb, $3)`,
      [ATTEMPT_ID, JSON.stringify(snapshot), CREATED_AT],
    );
    await expect(
      testDatabase.client.query(
        `INSERT INTO challenge_review_requests
           (challenge_phase_attempt_id, eligibility_snapshot, requested_at)
         VALUES ($1, '{"targetReached":false}'::jsonb, $2)`,
        [ATTEMPT_ID, CREATED_AT],
      ),
    ).rejects.toMatchObject({ code: "23505" });
    const stored = await testDatabase.client.query<{
      eligibility_snapshot: Record<string, unknown>;
    }>(
      `SELECT eligibility_snapshot
         FROM challenge_review_requests
        WHERE challenge_phase_attempt_id = $1`,
      [ATTEMPT_ID],
    );
    expect(stored.rows[0]?.eligibility_snapshot).toEqual(snapshot);
  });
});
