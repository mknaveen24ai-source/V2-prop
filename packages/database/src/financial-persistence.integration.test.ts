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
const ADMIN_ID = testId(2);
// P-01 / D-23: approval and payment need admin accounts other than the reviewer.
const APPROVER_ADMIN_ID = testId(903);
const PAYER_ADMIN_ID = testId(904);
const DUTY_CHAIN: Readonly<Record<string, readonly (readonly [string, string])[]>> = {
  APPROVED: [
    ["UNDER_REVIEW", ADMIN_ID],
    ["APPROVED", APPROVER_ADMIN_ID],
  ],
  PROCESSING: [
    ["UNDER_REVIEW", ADMIN_ID],
    ["APPROVED", APPROVER_ADMIN_ID],
    ["PROCESSING", PAYER_ADMIN_ID],
  ],
  PAID: [
    ["UNDER_REVIEW", ADMIN_ID],
    ["APPROVED", APPROVER_ADMIN_ID],
    ["PROCESSING", PAYER_ADMIN_ID],
    ["PAID", PAYER_ADMIN_ID],
  ],
};
const PRODUCT_ID = testId(3);
const CHALLENGE_ORDER_ID = testId(4);
const CHALLENGE_ID = testId(5);
const TRADING_ACCOUNT_ID = testId(6);
const FUNDED_ACCOUNT_ID = testId(7);
const INSTANCE_ID = testId(8);
const GENERATION_ID = testId(9);
const SCALING_CYCLE_ID = testId(10);
const FUNDED_RESET_ID = testId(11);
const CHECKOUT_ID = testId(12);
const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
const DAY_13_TABLES = [
  "balance_adjustments",
  "funded_resets",
  "ledger_entries",
  "ledger_transactions",
  "payment_events",
  "payment_mismatch_reviews",
  "payments",
  "payout_provider_transfers",
  "payout_requests",
  "payout_reviews",
  "payout_status_events",
  "refunds",
] as const;

function testId(sequence: number): string {
  return `018f47a4-7f2c-7b10-9f3b-${sequence.toString(16).padStart(12, "0")}`;
}

describe("PostgreSQL Day 13 financial persistence closure", () => {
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
      `INSERT INTO users (
         id, display_number, email_normalized, email_original, status, created_at, updated_at
       ) VALUES ($1, 130001, 'day13-user@example.test', 'Day13-User@Example.test',
                 'ACTIVE', $2, $2)`,
      [USER_ID, CREATED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO admin_identities (
         id, email_normalized, email_original, display_name, role, status, created_at, updated_at
       ) VALUES ($1, 'day13-admin@example.test', 'Day13-Admin@Example.test', 'Day 13 Admin',
                 'SUPER_ADMIN', 'ACTIVE', $2, $2),
                ($3, 'day13-approver@example.test', 'Day13-Approver@Example.test',
                 'Day 13 Approver', 'SUPER_ADMIN', 'ACTIVE', $2, $2),
                ($4, 'day13-payer@example.test', 'Day13-Payer@Example.test', 'Day 13 Payer',
                 'SUPER_ADMIN', 'ACTIVE', $2, $2)`,
      [ADMIN_ID, CREATED_AT, APPROVER_ADMIN_ID, PAYER_ADMIN_ID],
    );
    await testDatabase.client.query(
      `INSERT INTO challenge_products (
         id, product_version, challenge_type, account_size, base_price, currency, status,
         created_at, updated_at
       ) VALUES ($1, 1, 'ONE_STEP', '10000.00000000', '100.00000000', 'USD', 'ACTIVE',
                 $2, $2)`,
      [PRODUCT_ID, CREATED_AT],
    );
    await insertChallengeCheckoutFixture(testDatabase, {
      checkoutId: CHECKOUT_ID,
      userId: USER_ID,
      challengeProductId: PRODUCT_ID,
      productSnapshot: { version: 1 },
      unitBaseAmount: "100.00000000",
      unitFinalAmount: "100.00000000",
      status: "AWAITING_PAYMENT",
      createdAt: CREATED_AT,
    });
    await testDatabase.client.query(
      `INSERT INTO challenge_orders (
         id, public_order_id, checkout_id, user_id, challenge_product_id, product_snapshot, base_amount,
         final_amount, currency, code_application_type, status, created_at, updated_at
       ) VALUES ($1, 'PF-D13-ORDER-1', $2, $3, $4, '{"version":1}'::jsonb, '100.00000000',
                 '100.00000000', 'USD', 'NONE', 'CREATED', $5, $5)`,
      [CHALLENGE_ORDER_ID, CHECKOUT_ID, USER_ID, PRODUCT_ID, CREATED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO challenges (
         id, user_id, challenge_order_id, challenge_type, original_account_size,
         product_version, current_phase_number, status, created_at
       ) VALUES ($1, $2, $3, 'ONE_STEP', '10000.00000000', 1, 1, 'PASSED', $4)`,
      [CHALLENGE_ID, USER_ID, CHALLENGE_ORDER_ID, CREATED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO trading_accounts (
         id, user_id, public_account_id, purpose, currency, starting_balance, balance,
         equity_snapshot, floating_pnl_snapshot, realized_pnl_snapshot, status, rule_snapshot,
         rule_snapshot_version, created_at, updated_at
       ) VALUES ($1, $2, 'TF-D13-1', 'FUNDED', 'USD', '10000.00000000', '10000.00000000',
                 '10000.00000000', '0.00000000', '0.00000000', 'ACTIVE',
                 '{"version":1}'::jsonb, 1, $3, $3)`,
      [TRADING_ACCOUNT_ID, USER_ID, CREATED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO funded_accounts (
         id, user_id, source_challenge_id, public_account_id, public_number, mode,
         original_funded_size, current_funded_size, status, created_at, updated_at
       ) VALUES ($1, $2, $3, 'F-D13-1', 130001, 'SCALING', '10000.00000000',
                 '10000.00000000', 'ACTIVE', $4, $4)`,
      [FUNDED_ACCOUNT_ID, USER_ID, CHALLENGE_ID, CREATED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO funded_account_instances (
         id, funded_account_id, trading_account_id, instance_number, status, started_at
       ) VALUES ($1, $2, $3, 1, 'FAILED', $4)`,
      [INSTANCE_ID, FUNDED_ACCOUNT_ID, TRADING_ACCOUNT_ID, CREATED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO scaling_generations (
         id, funded_account_id, scale_level, generation_number, baseline, started_at
       ) VALUES ($1, $2, 0, 1, '10000.00000000', $3)`,
      [GENERATION_ID, FUNDED_ACCOUNT_ID, CREATED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO scaling_cycles (
         id, scaling_generation_id, cycle_number, baseline, target_profit_amount,
         target_equity, status, created_at
       ) VALUES ($1, $2, 1, '10000.00000000', '200.00000000', '10200.00000000',
                 'OPEN', $3)`,
      [SCALING_CYCLE_ID, GENERATION_ID, CREATED_AT],
    );
  });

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

  async function insertFundedReset(options?: {
    readonly currency?: string;
    readonly id?: string;
    readonly key?: string;
    readonly newInstanceId?: string | null;
    readonly resetPrice?: string;
    readonly status?: string;
  }): Promise<void> {
    const id = options?.id ?? FUNDED_RESET_ID;
    await testDatabase.client.query(
      `INSERT INTO funded_resets (
         id, funded_account_id, previous_instance_id, new_instance_id, reset_price,
         price_currency, status, idempotency_key, created_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        id,
        FUNDED_ACCOUNT_ID,
        INSTANCE_ID,
        options?.newInstanceId ?? null,
        options?.resetPrice ?? "150.00000000",
        options?.currency ?? "USD",
        options?.status ?? "REQUESTED_CUSTOM",
        options?.key ?? `reset-${id}`,
        CREATED_AT,
      ],
    );
  }

  async function insertPayment(options?: {
    readonly challengeCheckoutId?: string | null;
    readonly fundedResetId?: string | null;
    readonly id?: string;
    readonly provider?: string;
    readonly providerReference?: string | null;
    readonly purpose?: string;
    readonly sequence?: number;
  }): Promise<void> {
    const sequence = options?.sequence ?? 100;
    await testDatabase.client.query(
      `INSERT INTO payments (
         id, public_payment_id, idempotency_key, user_id, purpose, challenge_checkout_id,
         funded_reset_id, asset, status, provider, provider_reference, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'BTC', 'CREATED', $8, $9, $10, $10)`,
      [
        options?.id ?? testId(sequence),
        `PAY-D13-${sequence}`,
        `payment-key-${sequence}`,
        USER_ID,
        options?.purpose ?? "CHALLENGE_PURCHASE",
        options?.challengeCheckoutId === undefined ? CHECKOUT_ID : options.challengeCheckoutId,
        options?.fundedResetId ?? null,
        options?.provider ?? "TEST_PROVIDER",
        options?.providerReference ?? null,
        CREATED_AT,
      ],
    );
  }

  async function insertPayout(options?: {
    readonly approvedAmount?: string | null;
    readonly asset?: string;
    readonly currency?: string;
    readonly eligibleAmount?: string;
    readonly firmShare?: string | null;
    readonly forfeitedAmount?: string;
    readonly payoutType?: string;
    readonly requestedAmount?: string;
    readonly reservedAmount?: string;
    readonly scalingCycleId?: string | null;
    readonly sequence?: number;
    readonly splitFirmPct?: string | null;
    readonly splitTraderPct?: string | null;
    readonly status?: string;
    readonly traderNetAmount?: string | null;
    readonly version?: string;
  }): Promise<void> {
    const sequence = options?.sequence ?? 200;
    const status = options?.status ?? "REQUESTED";
    // One transaction: the deferred duty check (migration 0050) sees the events at commit.
    const client = await testDatabase.client.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO payout_requests (
         id, public_payout_id, idempotency_key, user_id, payout_type, funded_account_id,
         scaling_cycle_id, requested_gross_amount, eligible_gross_amount_snapshot,
         eligibility_snapshot, reserved_gross_amount, approved_gross_amount, trader_net_amount,
         firm_share, forfeited_amount, amount_currency, split_trader_pct, split_firm_pct, asset,
         network, wallet_address_encrypted, wallet_normalized_hash, status, requested_at, version
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, '{"version":1}'::jsonb,
                 $10, $11, $12, $13, $14, $15, $16, $17, $18, 'mainnet', 'enc:wallet',
                 $19, $20, $21, $22)`,
        [
          testId(sequence),
          `PAYOUT-D13-${sequence}`,
          `payout-key-${sequence}`,
          USER_ID,
          options?.payoutType ?? "FUNDED_NON_SCALING",
          FUNDED_ACCOUNT_ID,
          options?.scalingCycleId ?? null,
          options?.requestedAmount ?? "100.00000000",
          options?.eligibleAmount ?? "200.00000000",
          options?.reservedAmount ?? "0.00000000",
          options?.approvedAmount ?? null,
          options?.traderNetAmount ?? null,
          options?.firmShare ?? null,
          options?.forfeitedAmount ?? "0.00000000",
          options?.currency ?? "USD",
          options?.splitTraderPct ?? null,
          options?.splitFirmPct ?? null,
          options?.asset ?? "BTC",
          `wallet-hash-${sequence}`,
          status,
          CREATED_AT,
          options?.version ?? "0",
        ],
      );
      let from = "REQUESTED";
      for (const [to, adminId] of DUTY_CHAIN[status] ?? []) {
        await client.query(
          `INSERT INTO payout_status_events
             (id,payout_id,from_status,to_status,actor_type,actor_id,reason,created_at)
           VALUES (gen_random_uuid(),$1,$2,$3,'ADMIN',$4,'fixture',$5)`,
          [testId(sequence), from, to, adminId, CREATED_AT],
        );
        from = to;
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async function insertMismatchReview(options: {
    readonly asset?: string;
    readonly expectedQuantity?: string | null;
    readonly receivedQuantity?: string | null;
    readonly sequence: number;
  }): Promise<void> {
    await testDatabase.client.query(
      `INSERT INTO payment_mismatch_reviews (
         id, payment_id, admin_id, decision, reason, expected_asset_quantity,
         received_asset_quantity, asset, created_at
       ) VALUES ($1, $2, $3, 'ANY_FUTURE_DECISION', 'evidence', $4, $5, $6, $7)`,
      [
        testId(options.sequence),
        testId(122),
        ADMIN_ID,
        options.expectedQuantity === undefined ? "1.00000000" : options.expectedQuantity,
        options.receivedQuantity === undefined ? "0.00000000" : options.receivedQuantity,
        options.asset ?? "BTC",
        CREATED_AT,
      ],
    );
  }

  async function insertRefund(options: {
    readonly asset?: string;
    readonly assetQuantity?: string;
    readonly idempotencyKey?: string;
    readonly outcome?: string;
    readonly sequence: number;
  }): Promise<void> {
    await testDatabase.client.query(
      `INSERT INTO refunds (
         id, payment_id, asset_quantity, asset, network, status, reason, admin_id,
         provider_outcome_state, idempotency_key, created_at
       ) VALUES ($1, $2, $3, $4, 'test-network', 'OPEN_CUSTOM_STATUS', 'reason',
                 $5, $6, $7, $8)`,
      [
        testId(options.sequence),
        testId(140),
        options.assetQuantity ?? "0.10000000",
        options.asset ?? "BTC",
        ADMIN_ID,
        options.outcome ?? "PENDING",
        options.idempotencyKey ?? `refund-${options.sequence}`,
        CREATED_AT,
      ],
    );
  }

  async function insertProviderTransfer(options: {
    readonly asset?: string;
    readonly assetQuantity?: string;
    readonly feeAsset?: string | null;
    readonly feeQuantity?: string | null;
    readonly idempotencyKey?: string;
    readonly outcome?: string;
    readonly payoutSequence: number;
    readonly sequence: number;
  }): Promise<void> {
    await testDatabase.client.query(
      `INSERT INTO payout_provider_transfers (
         id, payout_id, provider, provider_idempotency_key, status, outcome_state,
         request_fingerprint, asset_quantity, asset, network, network_fee_quantity,
         network_fee_asset, created_at, updated_at
       ) VALUES ($1, $2, 'TEST_PROVIDER', $3, 'OPEN_PROVIDER_STATUS', $4, $5, $6, $7,
                 'test-network', $8, $9, $10, $10)`,
      [
        testId(options.sequence),
        testId(options.payoutSequence),
        options.idempotencyKey ?? `provider-key-${options.sequence}`,
        options.outcome ?? "PENDING",
        `fingerprint-${options.sequence}`,
        options.assetQuantity ?? "1.00000000",
        options.asset ?? "BTC",
        options.feeQuantity ?? null,
        options.feeAsset ?? null,
        CREATED_AT,
      ],
    );
  }

  async function insertLedgerTransaction(sequence: number, status = "POSTED"): Promise<void> {
    await testDatabase.client.query(
      `INSERT INTO ledger_transactions (
         id, transaction_type, source_type, source_id, idempotency_key, status,
         occurred_at, created_at
       ) VALUES ($1, 'OPEN_TRANSACTION_TYPE', 'OPEN_SOURCE_TYPE', $2, $3, $4, $5, $5)`,
      [testId(sequence), testId(sequence + 1000), `ledger-key-${sequence}`, status, CREATED_AT],
    );
  }

  async function insertLedgerEntry(options: {
    readonly amount?: string;
    readonly direction?: string;
    readonly sequence: number;
    readonly transactionSequence: number;
  }): Promise<void> {
    await testDatabase.client.query(
      `INSERT INTO ledger_entries (
         id, ledger_transaction_id, ledger_scope, account_id, user_id, entry_type,
         direction, amount, currency, created_at
       ) VALUES ($1, $2, 'OPEN_SCOPE', $3, $4, 'OPEN_ENTRY_TYPE', $5, $6, 'USD', $7)`,
      [
        testId(options.sequence),
        testId(options.transactionSequence),
        TRADING_ACCOUNT_ID,
        USER_ID,
        options.direction ?? "DEBIT",
        options.amount ?? "1.00000000",
        CREATED_AT,
      ],
    );
  }

  async function insertBalanceAdjustment(options: {
    readonly afterBalance?: string;
    readonly amount?: string;
    readonly beforeBalance?: string;
    readonly direction?: string;
    readonly ledgerSequence: number;
    readonly sequence: number;
  }): Promise<void> {
    await testDatabase.client.query(
      `INSERT INTO balance_adjustments (
         id, trading_account_id, ledger_transaction_id, direction, amount, before_balance,
         after_balance, reason, admin_id, created_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'correction', $8, $9)`,
      [
        testId(options.sequence),
        TRADING_ACCOUNT_ID,
        testId(options.ledgerSequence),
        options.direction ?? "DEBIT",
        options.amount ?? "1.00000000",
        options.beforeBalance ?? "10.00000000",
        options.afterBalance ?? "9.00000000",
        ADMIN_ID,
        CREATED_AT,
      ],
    );
  }

  it("retains exactly 12 Day 13 tables within 180 application tables and 68 migrations", async () => {
    const dayTables = await testDatabase.client.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = ANY($1::text[])
        ORDER BY table_name`,
      [[...DAY_13_TABLES]],
    );
    const allTables = await testDatabase.client.query<{ count: string }>(
      `SELECT COUNT(*) AS count FROM information_schema.tables
        WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
      [],
    );
    const migrations = await testDatabase.client.query<{ count: string }>(
      "SELECT COUNT(*) AS count FROM drizzle.__drizzle_migrations",
      [],
    );
    const excluded = await testDatabase.client.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = ANY($1::text[])`,
      [
        [
          "payout_reservations",
          "financial_projections",
          "reconciliation_runs",
          "competition_prizes",
        ],
      ],
    );

    expect(dayTables.rows.map((row) => row.table_name)).toEqual(DAY_13_TABLES);
    expect(allTables.rows[0]?.count).toBe("180");
    expect(migrations.rows[0]?.count).toBe("68");
    expect(excluded.rows).toHaveLength(0);
  });

  it("matches the exact payment column contract and supports provider-free CREATED rows", async () => {
    const columns = await testDatabase.client.query<{
      column_default: string | null;
      column_name: string;
      is_nullable: "NO" | "YES";
    }>(
      `SELECT column_name, is_nullable, column_default
         FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'payments'
        ORDER BY ordinal_position`,
      [],
    );

    expect(columns.rows.map((row) => row.column_name)).toEqual([
      "id",
      "public_payment_id",
      "idempotency_key",
      "user_id",
      "purpose",
      "funded_reset_id",
      "asset",
      "network",
      "expected_asset_quantity",
      "received_asset_quantity",
      "status",
      "provider",
      "provider_reference",
      "provider_status",
      "provider_metadata",
      "expires_at",
      "detected_at",
      "confirmed_at",
      "reconciled_at",
      "created_at",
      "updated_at",
      "version",
      "challenge_checkout_id",
      "challenge_reset_order_id",
      "last_provider_contact_at",
      "next_reconciliation_at",
      "reconciliation_attempt_count",
      "reconciliation_claim_id",
      "reconciliation_claimed_at",
      "manual_review_reason",
      "billing_obligation_id",
      "checkout_deadline_at",
      "provider_expires_at",
      "quote_expires_at",
      "intent_fingerprint",
      "reconciliation_consecutive_failures",
      "reconciliation_success_count",
      "last_reconciliation_success_at",
    ]);
    expect(
      columns.rows
        .filter((row) =>
          ["expected_asset_quantity", "received_asset_quantity"].includes(row.column_name),
        )
        .every((row) => row.is_nullable === "YES"),
    ).toBe(true);
    expect(columns.rows.find((row) => row.column_name === "id")?.column_default).toBeNull();
    expect(columns.rows.find((row) => row.column_name === "created_at")?.column_default).toBeNull();
    expect(
      columns.rows.some((row) =>
        [
          "expected_amount",
          "received_amount",
          "other_reference_id",
          "purpose_reference_id",
        ].includes(row.column_name),
      ),
    ).toBe(false);

    await insertPayment();
    const created = await testDatabase.client.query<{
      expected_asset_quantity: string | null;
      provider_reference: string | null;
      provider_metadata: Record<string, unknown>;
      version: string;
    }>(
      `SELECT expected_asset_quantity, provider_reference, provider_metadata, version
         FROM payments WHERE id = $1`,
      [testId(100)],
    );
    expect(created.rows[0]).toEqual({
      expected_asset_quantity: null,
      provider_reference: null,
      provider_metadata: {},
      version: "0",
    });
  });

  it("enforces payment purposes, explicit ownership, and quantity structure", async () => {
    await insertPayment({ sequence: 101 });
    await insertFundedReset();
    await insertPayment({
      challengeCheckoutId: null,
      fundedResetId: FUNDED_RESET_ID,
      purpose: "FUNDED_RESET",
      sequence: 102,
    });
    await expect(
      insertPayment({ purpose: "CHALLENGE_RESET", sequence: 103 }),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(insertPayment({ challengeCheckoutId: null, sequence: 104 })).rejects.toMatchObject(
      {
        code: "23514",
      },
    );
    await expect(
      insertPayment({ fundedResetId: FUNDED_RESET_ID, sequence: 105 }),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      testDatabase.client.query(`UPDATE payments SET expected_asset_quantity = 0 WHERE id = $1`, [
        testId(101),
      ]),
    ).rejects.toMatchObject({ code: "23514" });
    await testDatabase.client.query(
      `UPDATE payments SET received_asset_quantity = 0 WHERE id = $1`,
      [testId(101)],
    );
  });

  it("deduplicates provider references within provider scope only", async () => {
    await insertFundedReset();
    const fundedPayment = {
      challengeCheckoutId: null,
      fundedResetId: FUNDED_RESET_ID,
      purpose: "FUNDED_RESET",
    } as const;
    await insertPayment({ ...fundedPayment, providerReference: "invoice-1", sequence: 110 });
    await expect(
      insertPayment({ ...fundedPayment, providerReference: "invoice-1", sequence: 111 }),
    ).rejects.toMatchObject({ code: "23505" });
    await insertPayment({
      ...fundedPayment,
      provider: "OTHER_PROVIDER",
      providerReference: "invoice-1",
      sequence: 112,
    });
    await insertPayment({ ...fundedPayment, sequence: 113 });
    await insertPayment({ ...fundedPayment, sequence: 114 });
  });

  it("persists nullable-correlated payment events with safe metadata", async () => {
    await testDatabase.client.query(
      `INSERT INTO payment_events (
         id, provider, provider_event_id, normalized_status, payload_hash, received_at
       ) VALUES ($1, 'TEST_PROVIDER', 'event-1', 'OPEN_STATUS', 'hash-1', $2)`,
      [testId(120), CREATED_AT],
    );
    await expect(
      testDatabase.client.query(
        `INSERT INTO payment_events (
           id, provider, provider_event_id, normalized_status, payload_hash, received_at
         ) VALUES ($1, 'TEST_PROVIDER', 'event-1', 'OTHER', 'hash-2', $2)`,
        [testId(121), CREATED_AT],
      ),
    ).rejects.toMatchObject({ code: "23505" });
    await insertPayment({ sequence: 122 });
    await testDatabase.client.query(`UPDATE payment_events SET payment_id = $1 WHERE id = $2`, [
      testId(122),
      testId(120),
    ]);
    const event = await testDatabase.client.query<{ safe_metadata: Record<string, unknown> }>(
      "SELECT safe_metadata FROM payment_events WHERE id = $1",
      [testId(120)],
    );
    expect(event.rows[0]?.safe_metadata).toEqual({});
  });

  it("isolates mismatch quantity and asset checks while preserving open decision history", async () => {
    await insertPayment({ sequence: 122 });
    await insertMismatchReview({ asset: "BTC", sequence: 123 });
    await insertMismatchReview({ asset: "USDT", sequence: 124 });
    await insertMismatchReview({ expectedQuantity: null, receivedQuantity: null, sequence: 128 });

    await expect(
      insertMismatchReview({ expectedQuantity: "0", sequence: 125 }),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      insertMismatchReview({ receivedQuantity: "-0.00000001", sequence: 126 }),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(insertMismatchReview({ asset: "ETH", sequence: 127 })).rejects.toMatchObject({
      code: "23514",
    });

    const columns = await testDatabase.client.query<{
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

    const history = await testDatabase.client.query<{
      asset: string;
      decision: string;
      expected_asset_quantity: string | null;
      received_asset_quantity: string | null;
    }>(
      `SELECT asset,decision,expected_asset_quantity,received_asset_quantity
         FROM payment_mismatch_reviews ORDER BY id`,
      [],
    );
    expect(history.rows).toEqual([
      {
        asset: "BTC",
        decision: "ANY_FUTURE_DECISION",
        expected_asset_quantity: "1.000000000000000000",
        received_asset_quantity: "0.000000000000000000",
      },
      {
        asset: "USDT",
        decision: "ANY_FUTURE_DECISION",
        expected_asset_quantity: "1.000000000000000000",
        received_asset_quantity: "0.000000000000000000",
      },
      {
        asset: "BTC",
        decision: "ANY_FUTURE_DECISION",
        expected_asset_quantity: null,
        received_asset_quantity: null,
      },
    ]);
  });

  it("isolates funded reset price and currency checks while keeping status open", async () => {
    await insertFundedReset({ status: "FUTURE_OPEN_STATUS" });
    const reset = await testDatabase.client.query<{
      new_instance_id: string | null;
      status: string;
      version: string;
    }>("SELECT new_instance_id, status, version FROM funded_resets", []);
    expect(reset.rows[0]).toEqual({
      new_instance_id: null,
      status: "FUTURE_OPEN_STATUS",
      version: "0",
    });
    await expect(insertFundedReset({ id: testId(130), resetPrice: "0" })).rejects.toMatchObject({
      code: "23514",
    });
    await expect(
      insertFundedReset({ currency: "EUR", id: testId(131), resetPrice: "1" }),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      insertFundedReset({ id: testId(132), key: `reset-${FUNDED_RESET_ID}` }),
    ).rejects.toMatchObject({ code: "23505" });
    const columns = await testDatabase.client.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'funded_resets'`,
      [],
    );
    expect(columns.rows.some((row) => row.column_name === "payment_id")).toBe(false);
  });

  it("isolates refund quantity, asset, outcome, and idempotency checks", async () => {
    await insertPayment({ sequence: 140 });
    await insertRefund({ asset: "BTC", outcome: "PENDING", sequence: 141 });
    await insertRefund({ asset: "USDT", outcome: "CONFIRMED", sequence: 142 });
    await insertRefund({ outcome: "REJECTED", sequence: 143 });
    await insertRefund({ outcome: "UNKNOWN", sequence: 144 });

    await expect(insertRefund({ assetQuantity: "0", sequence: 145 })).rejects.toMatchObject({
      code: "23514",
    });
    await expect(insertRefund({ asset: "ETH", sequence: 146 })).rejects.toMatchObject({
      code: "23514",
    });
    await expect(insertRefund({ outcome: "LOST", sequence: 147 })).rejects.toMatchObject({
      code: "23514",
    });
    await insertRefund({ idempotencyKey: "refund-duplicate", sequence: 148 });
    await expect(
      insertRefund({ idempotencyKey: "refund-duplicate", sequence: 149 }),
    ).rejects.toMatchObject({ code: "23505" });
  });

  it("enforces owner-supported payout types and USD obligation units", async () => {
    await insertPayout({ sequence: 150, status: "REJECTED" });
    await insertPayout({
      payoutType: "FUNDED_SCALING",
      scalingCycleId: SCALING_CYCLE_ID,
      sequence: 151,
      status: "REJECTED",
    });
    await expect(
      insertPayout({ payoutType: "AFFILIATE", sequence: 152, status: "REJECTED" }),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      insertPayout({ payoutType: "COMPETITION_PRIZE", sequence: 153, status: "REJECTED" }),
    ).rejects.toMatchObject({ message: "COMPETITION_PRIZE_PAYOUT_NOT_ELIGIBLE" });
    await expect(
      insertPayout({ payoutType: "FUNDED_SCALING", sequence: 154, status: "REJECTED" }),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      insertPayout({
        payoutType: "FUNDED_NON_SCALING",
        scalingCycleId: SCALING_CYCLE_ID,
        sequence: 155,
        status: "REJECTED",
      }),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      insertPayout({ currency: "EUR", sequence: 156, status: "REJECTED" }),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      insertPayout({ asset: "ETH", sequence: 157, status: "REJECTED" }),
    ).rejects.toMatchObject({ code: "23514" });
    const payout = await testDatabase.client.query<{ reserved_gross_amount: string }>(
      "SELECT reserved_gross_amount FROM payout_requests WHERE id = $1",
      [testId(150)],
    );
    expect(payout.rows[0]?.reserved_gross_amount).toBe("0.00000000");
    const columns = await testDatabase.client.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'payout_requests'`,
      [],
    );
    expect(
      columns.rows.some((row) =>
        ["network_fee_amount", "affiliate_id", "competition_id", "source_id"].includes(
          row.column_name,
        ),
      ),
    ).toBe(false);
  });

  it("isolates every behaviorally independent payout numeric check", async () => {
    const invalidCases = [
      { requestedAmount: "0", sequence: 158 },
      { eligibleAmount: "100", requestedAmount: "101", sequence: 159 },
      { reservedAmount: "-0.00000001", sequence: 160 },
      { reservedAmount: "101", sequence: 161 },
      { approvedAmount: "-0.00000001", sequence: 162 },
      { approvedAmount: "101", eligibleAmount: "200", sequence: 163 },
      { sequence: 164, traderNetAmount: "-0.00000001" },
      { firmShare: "-0.00000001", sequence: 165 },
      { forfeitedAmount: "-0.00000001", sequence: 166 },
      { forfeitedAmount: "101", sequence: 167 },
      { sequence: 168, splitTraderPct: "-0.00000001" },
      { sequence: 169, splitTraderPct: "100.00000001" },
      { sequence: 170, splitFirmPct: "-0.00000001" },
      { sequence: 171, splitFirmPct: "100.00000001" },
      { sequence: 172, version: "-1" },
    ] as const;

    for (const options of invalidCases) {
      await expect(insertPayout({ ...options, status: "REJECTED" })).rejects.toMatchObject({
        code: "23514",
      });
    }
  });

  it("retains every locked payout numeric CHECK including logically implied checks", async () => {
    const expectedNames = [
      "payout_requests_approved_gross_amount_check",
      "payout_requests_eligible_gross_amount_snapshot_check",
      "payout_requests_firm_share_check",
      "payout_requests_forfeited_amount_check",
      "payout_requests_requested_gross_amount_check",
      "payout_requests_requested_not_above_eligible_check",
      "payout_requests_reserved_gross_amount_check",
      "payout_requests_split_firm_pct_check",
      "payout_requests_split_trader_pct_check",
      "payout_requests_trader_net_amount_check",
      "payout_requests_version_check",
    ] as const;
    const constraints = await testDatabase.client.query<{
      definition: string;
      name: string;
    }>(
      `SELECT conname AS name,
              replace(
                regexp_replace(pg_get_constraintdef(oid, true), '[[:space:]()]', '', 'g'),
                '::numeric',
                ''
              ) AS definition
         FROM pg_constraint
        WHERE conrelid = 'public.payout_requests'::regclass
          AND conname = ANY($1::text[])
        ORDER BY conname`,
      [[...expectedNames]],
    );
    const definitions = new Map(
      constraints.rows.map((constraint) => [constraint.name, constraint.definition]),
    );

    expect(constraints.rows.map((constraint) => constraint.name)).toEqual(expectedNames);
    expect(definitions.get("payout_requests_eligible_gross_amount_snapshot_check")).toBe(
      "CHECKeligible_gross_amount_snapshot>=0",
    );
    expect(definitions.get("payout_requests_approved_gross_amount_check")).toBe(
      "CHECKapproved_gross_amountISNULLORapproved_gross_amount>=0ANDapproved_gross_amount<=requested_gross_amountANDapproved_gross_amount<=eligible_gross_amount_snapshot",
    );
  });

  it("accepts every locked payout numeric boundary", async () => {
    await insertPayout({
      approvedAmount: "0",
      forfeitedAmount: "0",
      reservedAmount: "0",
      sequence: 173,
      splitFirmPct: "0",
      splitTraderPct: "0",
      status: "REJECTED",
    });
    await insertPayout({
      approvedAmount: "100",
      forfeitedAmount: "100",
      reservedAmount: "100",
      sequence: 174,
      splitFirmPct: "100",
      splitTraderPct: "100",
      status: "REJECTED",
    });

    const boundaries = await testDatabase.client.query<{
      approved_gross_amount: string;
      forfeited_amount: string;
      reserved_gross_amount: string;
      split_firm_pct: string;
      split_trader_pct: string;
    }>(
      `SELECT approved_gross_amount, forfeited_amount, reserved_gross_amount,
              split_firm_pct, split_trader_pct
         FROM payout_requests WHERE id = ANY($1::uuid[]) ORDER BY id`,
      [[testId(173), testId(174)]],
    );
    expect(boundaries.rows).toEqual([
      {
        approved_gross_amount: "0.00000000",
        forfeited_amount: "0.00000000",
        reserved_gross_amount: "0.00000000",
        split_firm_pct: "0.00000000",
        split_trader_pct: "0.00000000",
      },
      {
        approved_gross_amount: "100.00000000",
        forfeited_amount: "100.00000000",
        reserved_gross_amount: "100.00000000",
        split_firm_pct: "100.00000000",
        split_trader_pct: "100.00000000",
      },
    ]);
  });

  it("allows only one active funded payout while preserving terminal history", async () => {
    for (const [offset, status] of [
      "REQUESTED",
      "UNDER_REVIEW",
      "APPROVED",
      "PROCESSING",
    ].entries()) {
      await insertPayout({ sequence: 170 + offset * 2, status });
      await expect(
        insertPayout({ sequence: 171 + offset * 2, status: "REQUESTED" }),
      ).rejects.toMatchObject({ code: "23505" });
      // Status events are append-only (0050); TRUNCATE clears the fixture chain.
      await testDatabase.client.query("TRUNCATE payout_requests CASCADE", []);
    }
    for (const [offset, status] of ["REJECTED", "CANCELLED", "PAID"].entries()) {
      await insertPayout({ sequence: 180 + offset * 2, status });
      await insertPayout({ sequence: 181 + offset * 2, status: "REQUESTED" });
      // Status events are append-only (0050); TRUNCATE clears the fixture chain.
      await testDatabase.client.query("TRUNCATE payout_requests CASCADE", []);
    }
  });

  it("allows rejected or cancelled scaling retries but blocks active or paid cycle reuse", async () => {
    await insertPayout({
      payoutType: "FUNDED_SCALING",
      scalingCycleId: SCALING_CYCLE_ID,
      sequence: 190,
      status: "REQUESTED",
    });
    await expect(
      insertPayout({
        payoutType: "FUNDED_SCALING",
        scalingCycleId: SCALING_CYCLE_ID,
        sequence: 191,
        status: "REQUESTED",
      }),
    ).rejects.toMatchObject({ code: "23505" });
    // Status events are append-only (0050); TRUNCATE clears the fixture chain.
    await testDatabase.client.query("TRUNCATE payout_requests CASCADE", []);

    for (const [offset, status] of ["REJECTED", "CANCELLED"].entries()) {
      await insertPayout({
        payoutType: "FUNDED_SCALING",
        scalingCycleId: SCALING_CYCLE_ID,
        sequence: 192 + offset * 2,
        status,
      });
      await insertPayout({
        payoutType: "FUNDED_SCALING",
        scalingCycleId: SCALING_CYCLE_ID,
        sequence: 193 + offset * 2,
        status: "REQUESTED",
      });
      // Status events are append-only (0050); TRUNCATE clears the fixture chain.
      await testDatabase.client.query("TRUNCATE payout_requests CASCADE", []);
    }

    await insertPayout({
      payoutType: "FUNDED_SCALING",
      scalingCycleId: SCALING_CYCLE_ID,
      sequence: 198,
      status: "PAID",
    });
    await expect(
      insertPayout({
        payoutType: "FUNDED_SCALING",
        scalingCycleId: SCALING_CYCLE_ID,
        sequence: 199,
        status: "REQUESTED",
      }),
    ).rejects.toMatchObject({ code: "23505" });
  });

  it("persists exact payout review decisions and append-oriented review history", async () => {
    await insertPayout({ sequence: 210, status: "UNDER_REVIEW" });
    const decisions = [
      "APPROVE_EXACT",
      "APPROVE_REDUCED",
      "REJECT_KEEP",
      "REJECT_FORFEIT",
      "CANCEL",
    ];
    for (const [offset, decision] of decisions.entries()) {
      await testDatabase.client.query(
        `INSERT INTO payout_reviews (
           id, payout_id, admin_id, decision, original_requested_amount,
           eligible_amount_snapshot, profit_treatment, internal_reason, created_at
         ) VALUES ($1, $2, $3, $4, '100', '200', $5, 'reason', $6)`,
        [
          testId(211 + offset),
          testId(210),
          ADMIN_ID,
          decision,
          offset % 2 === 0 ? null : offset % 3 === 0 ? "FORFEIT" : "KEEP",
          CREATED_AT,
        ],
      );
    }
    await expect(
      testDatabase.client.query(
        `INSERT INTO payout_reviews (
           id, payout_id, admin_id, decision, original_requested_amount,
           eligible_amount_snapshot, internal_reason, created_at
         ) VALUES ($1, $2, $3, 'HOLD', '100', '200', 'bad', $4)`,
        [testId(217), testId(210), ADMIN_ID, CREATED_AT],
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("isolates provider transfer quantities, assets, fees, outcomes, and uniqueness", async () => {
    for (const [offset, outcome] of ["PENDING", "CONFIRMED", "REJECTED", "UNKNOWN"].entries()) {
      await insertPayout({ sequence: 220 + offset, status: "REJECTED" });
      await insertProviderTransfer({
        outcome,
        payoutSequence: 220 + offset,
        sequence: 320 + offset,
      });
    }

    await insertPayout({ sequence: 224, status: "REJECTED" });
    await insertProviderTransfer({
      feeAsset: "BTC",
      feeQuantity: "0.00000001",
      payoutSequence: 224,
      sequence: 324,
    });
    await insertPayout({ sequence: 225, status: "REJECTED" });
    await insertProviderTransfer({
      feeAsset: "USDT",
      feeQuantity: "1.00000000",
      payoutSequence: 225,
      sequence: 325,
    });

    const transfer = await testDatabase.client.query<{ outcome_state: string; version: string }>(
      "SELECT outcome_state, version FROM payout_provider_transfers WHERE id = $1",
      [testId(323)],
    );
    expect(transfer.rows[0]).toEqual({ outcome_state: "UNKNOWN", version: "0" });

    await insertPayout({ sequence: 226, status: "REJECTED" });
    await expect(
      insertProviderTransfer({ outcome: "LOST", payoutSequence: 226, sequence: 326 }),
    ).rejects.toMatchObject({ code: "23514" });

    await insertPayout({ sequence: 227, status: "REJECTED" });
    await expect(
      insertProviderTransfer({
        assetQuantity: "0.00000000",
        payoutSequence: 227,
        sequence: 327,
      }),
    ).rejects.toMatchObject({ code: "23514" });

    await insertPayout({ sequence: 228, status: "REJECTED" });
    await expect(
      insertProviderTransfer({ asset: "ETH", payoutSequence: 228, sequence: 328 }),
    ).rejects.toMatchObject({ code: "23514" });

    await insertPayout({ sequence: 229, status: "REJECTED" });
    await expect(
      insertProviderTransfer({
        feeAsset: "BTC",
        feeQuantity: "-0.00000001",
        payoutSequence: 229,
        sequence: 329,
      }),
    ).rejects.toMatchObject({ code: "23514" });

    await insertPayout({ sequence: 230, status: "REJECTED" });
    await expect(
      insertProviderTransfer({
        feeQuantity: "0.10000000",
        payoutSequence: 230,
        sequence: 330,
      }),
    ).rejects.toMatchObject({ code: "23514" });

    await insertPayout({ sequence: 231, status: "REJECTED" });
    await expect(
      insertProviderTransfer({
        feeAsset: "BTC",
        feeQuantity: null,
        payoutSequence: 231,
        sequence: 331,
      }),
    ).rejects.toMatchObject({ code: "23514" });

    await insertPayout({ sequence: 232, status: "REJECTED" });
    await expect(
      insertProviderTransfer({
        feeAsset: "ETH",
        feeQuantity: "0.10000000",
        payoutSequence: 232,
        sequence: 332,
      }),
    ).rejects.toMatchObject({ code: "23514" });

    await insertPayout({ sequence: 233, status: "REJECTED" });
    await insertPayout({ sequence: 234, status: "REJECTED" });
    await insertProviderTransfer({
      idempotencyKey: "duplicate-provider-key",
      payoutSequence: 233,
      sequence: 333,
    });
    await expect(
      insertProviderTransfer({
        idempotencyKey: "duplicate-provider-key",
        payoutSequence: 234,
        sequence: 334,
      }),
    ).rejects.toMatchObject({ code: "23505" });

    await insertPayout({ sequence: 235, status: "REJECTED" });
    await insertProviderTransfer({ payoutSequence: 235, sequence: 335 });
    await expect(
      insertProviderTransfer({ payoutSequence: 235, sequence: 336 }),
    ).rejects.toMatchObject({ code: "23505" });
  });

  it("stores payout timelines with open actors and exact payout statuses", async () => {
    await insertPayout({ sequence: 230, status: "REQUESTED" });
    await testDatabase.client.query(
      `INSERT INTO payout_status_events (
         id, payout_id, from_status, to_status, actor_type, actor_id, created_at
       ) VALUES ($1, $2, NULL, 'REQUESTED', 'FUTURE_ACTOR_TYPE', NULL, $3),
                ($4, $2, 'REQUESTED', 'UNDER_REVIEW', 'ADMINISH', $5, $3)`,
      [testId(231), testId(230), CREATED_AT, testId(232), ADMIN_ID],
    );
    await expect(
      testDatabase.client.query(
        `INSERT INTO payout_status_events (
           id, payout_id, to_status, actor_type, created_at
         ) VALUES ($1, $2, 'EXPIRED', 'SYSTEM', $3)`,
        [testId(233), testId(230), CREATED_AT],
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("enforces operational ledger structure without a debit-credit balancing rule", async () => {
    await insertLedgerTransaction(240);
    await expect(insertLedgerTransaction(241, "UNSUPPORTED")).rejects.toMatchObject({
      code: "23514",
    });
    await expect(
      testDatabase.client.query(
        `INSERT INTO ledger_transactions (
           id, transaction_type, source_type, source_id, idempotency_key, status,
           occurred_at, created_at
         ) VALUES ($1, 'OTHER', 'OTHER', $2, 'ledger-key-240', 'POSTED', $3, $3)`,
        [testId(242), testId(1242), CREATED_AT],
      ),
    ).rejects.toMatchObject({ code: "23505" });
    await insertLedgerEntry({ direction: "DEBIT", sequence: 243, transactionSequence: 240 });
    await insertLedgerEntry({ direction: "CREDIT", sequence: 244, transactionSequence: 240 });
    await expect(
      insertLedgerEntry({ amount: "0.00000000", sequence: 245, transactionSequence: 240 }),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      insertLedgerEntry({ amount: "-0.00000001", sequence: 246, transactionSequence: 240 }),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      insertLedgerEntry({ direction: "SIDEWAYS", sequence: 247, transactionSequence: 240 }),
    ).rejects.toMatchObject({ code: "23514" });
    const count = await testDatabase.client.query<{ count: string }>(
      "SELECT COUNT(*) AS count FROM ledger_entries WHERE ledger_transaction_id = $1",
      [testId(240)],
    );
    expect(count.rows[0]?.count).toBe("2");
  });

  it("supports signed balance snapshots and one adjustment per ledger transaction", async () => {
    await insertLedgerTransaction(250);
    await insertBalanceAdjustment({
      afterBalance: "5.00000000",
      beforeBalance: "-5.00000000",
      ledgerSequence: 250,
      sequence: 350,
    });

    await insertLedgerTransaction(251);
    await insertBalanceAdjustment({
      afterBalance: "-5.00000000",
      beforeBalance: "5.00000000",
      ledgerSequence: 251,
      sequence: 351,
    });

    await insertLedgerTransaction(252);
    await expect(
      insertBalanceAdjustment({ amount: "0.00000000", ledgerSequence: 252, sequence: 352 }),
    ).rejects.toMatchObject({ code: "23514" });

    await insertLedgerTransaction(253);
    await expect(
      insertBalanceAdjustment({ amount: "-0.00000001", ledgerSequence: 253, sequence: 353 }),
    ).rejects.toMatchObject({ code: "23514" });

    await insertLedgerTransaction(254);
    await expect(
      insertBalanceAdjustment({ direction: "SIDEWAYS", ledgerSequence: 254, sequence: 354 }),
    ).rejects.toMatchObject({ code: "23514" });

    await insertLedgerTransaction(255);
    await insertBalanceAdjustment({ ledgerSequence: 255, sequence: 355 });
    await expect(
      insertBalanceAdjustment({ ledgerSequence: 255, sequence: 356 }),
    ).rejects.toMatchObject({ code: "23505" });
  });

  it("has exactly the 26 current NO ACTION foreign keys", async () => {
    const foreignKeys = await testDatabase.client.query<{
      child_column: string;
      child_table: string;
      delete_action: string;
      parent_column: string;
      parent_table: string;
      update_action: string;
    }>(
      `SELECT child.relname AS child_table,
              child_attribute.attname AS child_column,
              parent.relname AS parent_table,
              parent_attribute.attname AS parent_column,
              con.confdeltype AS delete_action,
              con.confupdtype AS update_action
         FROM pg_constraint AS con
         JOIN pg_class AS child ON child.oid = con.conrelid
         JOIN pg_class AS parent ON parent.oid = con.confrelid
         JOIN LATERAL unnest(con.conkey, con.confkey)
              AS keys(child_number, parent_number) ON true
         JOIN pg_attribute AS child_attribute
           ON child_attribute.attrelid = child.oid AND child_attribute.attnum = keys.child_number
         JOIN pg_attribute AS parent_attribute
           ON parent_attribute.attrelid = parent.oid AND parent_attribute.attnum = keys.parent_number
        WHERE con.contype = 'f' AND child.relname = ANY($1::text[])
        ORDER BY child.relname, child_attribute.attname`,
      [[...DAY_13_TABLES]],
    );
    expect(
      foreignKeys.rows.map(
        (row) => `${row.child_table}.${row.child_column}->${row.parent_table}.${row.parent_column}`,
      ),
    ).toEqual([
      "balance_adjustments.admin_id->admin_identities.id",
      "balance_adjustments.ledger_transaction_id->ledger_transactions.id",
      "balance_adjustments.trading_account_id->trading_accounts.id",
      "funded_resets.funded_account_id->funded_accounts.id",
      "funded_resets.new_instance_id->funded_account_instances.id",
      "funded_resets.previous_instance_id->funded_account_instances.id",
      "ledger_entries.ledger_transaction_id->ledger_transactions.id",
      "ledger_entries.user_id->users.id",
      "payment_events.payment_id->payments.id",
      "payment_mismatch_reviews.admin_id->admin_identities.id",
      "payment_mismatch_reviews.payment_id->payments.id",
      "payments.billing_obligation_id->billing_obligations.id",
      "payments.challenge_checkout_id->challenge_checkouts.id",
      "payments.challenge_reset_order_id->challenge_reset_orders.id",
      "payments.funded_reset_id->funded_resets.id",
      "payments.user_id->users.id",
      "payout_provider_transfers.payout_id->payout_requests.id",
      "payout_requests.competition_prize_award_id->competition_prize_awards.id",
      "payout_requests.funded_account_id->funded_accounts.id",
      "payout_requests.scaling_cycle_id->scaling_cycles.id",
      "payout_requests.user_id->users.id",
      "payout_reviews.admin_id->admin_identities.id",
      "payout_reviews.payout_id->payout_requests.id",
      "payout_status_events.payout_id->payout_requests.id",
      "refunds.admin_id->admin_identities.id",
      "refunds.payment_id->payments.id",
    ]);
    expect(foreignKeys.rows).toHaveLength(26);
    expect(
      foreignKeys.rows.every((row) => row.delete_action === "a" && row.update_action === "a"),
    ).toBe(true);
  });

  it("has exactly the 54 current physical BTREE indexes with exact key ordering", async () => {
    const indexes = await testDatabase.client.query<{
      columns: string[];
      expressions: string | null;
      index_definition: string;
      index_name: string;
      is_primary: boolean;
      is_unique: boolean;
      method: string;
      predicate: string | null;
      table_name: string;
    }>(
      `SELECT table_class.relname AS table_name,
              index_class.relname AS index_name,
              index.indisunique AS is_unique,
              index.indisprimary AS is_primary,
              method.amname AS method,
              pg_get_expr(index.indpred, index.indrelid) AS predicate,
              pg_get_expr(index.indexprs, index.indrelid) AS expressions,
              pg_get_indexdef(index.indexrelid) AS index_definition,
              array_agg(pg_get_indexdef(index.indexrelid, position.number, true) ||
                        CASE WHEN (index.indoption[position.number - 1] & 1) = 1
                             THEN ' DESC' ELSE '' END
                        ORDER BY position.number) AS columns
         FROM pg_index AS index
         JOIN pg_class AS table_class ON table_class.oid = index.indrelid
         JOIN pg_class AS index_class ON index_class.oid = index.indexrelid
         JOIN pg_am AS method ON method.oid = index_class.relam
         JOIN LATERAL generate_series(1, index.indnkeyatts) AS position(number) ON true
        WHERE table_class.relname = ANY($1::text[])
        GROUP BY table_class.relname, index_class.relname, index.indisunique, index.indisprimary,
                 method.amname, index.indpred, index.indexprs, index.indrelid, index.indexrelid
        ORDER BY table_class.relname, index_class.relname`,
      [[...DAY_13_TABLES]],
    );
    const signatures = indexes.rows
      .map(
        (row) =>
          `${row.table_name}.${row.is_primary ? "PK" : row.is_unique ? "UNIQUE" : row.index_name}:${row.columns.join(",")}`,
      )
      .sort();
    expect(signatures).toEqual(
      [
        "balance_adjustments.PK:id",
        "balance_adjustments.UNIQUE:ledger_transaction_id",
        "balance_adjustments.balance_adjustments_account_created_idx:trading_account_id,created_at DESC",
        "funded_resets.PK:id",
        "funded_resets.UNIQUE:idempotency_key",
        "funded_resets.funded_resets_account_created_idx:funded_account_id,created_at DESC",
        "ledger_entries.PK:id",
        "ledger_entries.ledger_entries_scope_account_created_idx:ledger_scope,account_id,created_at",
        "ledger_entries.ledger_entries_transaction_idx:ledger_transaction_id",
        "ledger_entries.ledger_entries_user_created_idx:user_id,created_at",
        "ledger_transactions.PK:id",
        "ledger_transactions.UNIQUE:idempotency_key",
        "ledger_transactions.ledger_transactions_source_idx:source_type,source_id",
        "ledger_transactions.ledger_transactions_status_created_idx:status,created_at",
        "payment_events.PK:id",
        "payment_events.UNIQUE:provider,provider_event_id",
        "payment_events.payment_events_payment_idx:payment_id",
        "payment_mismatch_reviews.PK:id",
        "payment_mismatch_reviews.payment_mismatch_reviews_payment_created_idx:payment_id,created_at DESC",
        "payments.PK:id",
        "payments.UNIQUE:challenge_checkout_id",
        "payments.UNIQUE:challenge_reset_order_id",
        "payments.UNIQUE:idempotency_key",
        "payments.UNIQUE:provider,intent_fingerprint",
        "payments.UNIQUE:provider,provider_reference",
        "payments.UNIQUE:public_payment_id",
        "payments.payments_funded_reset_idx:funded_reset_id",
        "payments.UNIQUE:billing_obligation_id",
        "payments.payments_reconciliation_due_idx:next_reconciliation_at,status",
        "payments.payments_status_created_idx:status,created_at",
        "payments.payments_user_created_idx:user_id,created_at DESC",
        "payout_provider_transfers.PK:id",
        "payout_provider_transfers.UNIQUE:payout_id",
        "payout_provider_transfers.UNIQUE:network,lower(provider_reference)",
        "payout_provider_transfers.UNIQUE:provider_idempotency_key",
        "payout_provider_transfers.payout_provider_transfers_outcome_reconcile_idx:outcome_state,last_reconciled_at",
        "payout_requests.PK:id",
        "payout_requests.UNIQUE:competition_prize_award_id",
        "payout_requests.UNIQUE:funded_account_id",
        "payout_requests.UNIQUE:idempotency_key",
        "payout_requests.UNIQUE:public_payout_id",
        "payout_requests.UNIQUE:scaling_cycle_id",
        "payout_requests.payout_requests_funded_requested_idx:funded_account_id,requested_at DESC",
        "payout_requests.payout_requests_scaling_cycle_idx:scaling_cycle_id",
        "payout_requests.payout_requests_status_requested_idx:status,requested_at",
        "payout_requests.payout_requests_user_requested_idx:user_id,requested_at DESC",
        "payout_reviews.PK:id",
        "payout_reviews.payout_reviews_payout_created_idx:payout_id,created_at DESC",
        "payout_status_events.PK:id",
        "payout_status_events.payout_status_events_payout_created_idx:payout_id,created_at",
        "refunds.PK:id",
        "refunds.UNIQUE:idempotency_key",
        "refunds.refunds_outcome_reconcile_idx:provider_outcome_state,last_reconciled_at",
        "refunds.refunds_payment_created_idx:payment_id,created_at DESC",
      ].sort(),
    );
    expect(indexes.rows).toHaveLength(54);
    expect(indexes.rows.every((row) => row.method === "btree")).toBe(true);
    // P-02 review M-2: the only expression index is the per-network, case-insensitive uniqueness
    // of an on-chain transaction reference.
    expect(
      indexes.rows.filter((row) => row.expressions !== null).map((row) => row.index_name),
    ).toEqual(["payout_provider_transfers_network_reference_unique"]);
    const partialIndexes = indexes.rows.filter((row) => row.predicate !== null);
    expect(partialIndexes.map((row) => row.index_name).sort()).toEqual([
      "payments_billing_obligation_unique",
      "payments_challenge_checkout_unique",
      "payments_challenge_reset_order_unique",
      "payments_provider_intent_fingerprint_unique",
      "payments_provider_reference_unique",
      "payout_provider_transfers_network_reference_unique",
      "payout_requests_active_funded_account_unique",
      "payout_requests_active_paid_scaling_cycle_unique",
      "payout_requests_competition_prize_award_unique",
    ]);
    expect(
      partialIndexes.find((row) => row.index_name === "payments_provider_reference_unique")
        ?.index_definition,
    ).toContain("WHERE (provider_reference IS NOT NULL)");
    expect(
      partialIndexes.find(
        (row) => row.index_name === "payout_requests_active_funded_account_unique",
      )?.predicate,
    ).toContain(
      "(status = ANY (ARRAY['REQUESTED'::text, 'UNDER_REVIEW'::text, 'APPROVED'::text, 'PROCESSING'::text]))",
    );
    expect(
      partialIndexes.find(
        (row) => row.index_name === "payout_requests_active_paid_scaling_cycle_unique",
      )?.predicate,
    ).toContain("'PAID'::text");
  });
});
