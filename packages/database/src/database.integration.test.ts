import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { allocateDisplayNumber } from "./operations/index.js";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
  verifyCurrentDatabase,
} from "./test-utils/index.js";
import { withTransaction } from "./transactions/index.js";
import type { IsolatedTestDatabase } from "./test-utils/index.js";

const FIRST_ID = "018f47a4-7f2c-7b10-9f3b-62bba1aa0001";
const AGGREGATE_ID = "018f47a4-7f2c-7b10-9f3b-62bba1aa0002";
const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));

describe("PostgreSQL database foundation", () => {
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

  it("applies the fresh canonical migration chain", async () => {
    const tables = await testDatabase.client.query<{ table_name: string }>(
      `SELECT table_name
         FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_type = 'BASE TABLE'
        ORDER BY table_name`,
      [],
    );

    expect(tables.rows.map((row) => row.table_name)).toEqual([
      "account_activity_events",
      "account_day_authorities",
      "account_day_boundary_releases",
      "account_events",
      "account_lifecycle_accounts",
      "account_lifecycle_adoptions",
      "account_lifecycle_holds",
      "account_lifecycles",
      "account_liquidation_attempts",
      "account_liquidation_intents",
      "account_risk_holds",
      "admin_audit_events",
      "admin_break_glass_sessions",
      "admin_credentials",
      "admin_governance_requests",
      "admin_identities",
      "admin_invitations",
      "admin_operational_actions",
      "admin_permissions",
      "admin_sessions",
      "admin_totp_recovery_codes",
      "affiliate_attribution_periods",
      "affiliate_attributions",
      "affiliate_category_policy_versions",
      "affiliate_codes",
      "affiliate_commission_events",
      "affiliate_commission_overrides",
      "affiliate_commissions",
      "affiliate_customer_links",
      "affiliate_discount_redemptions",
      "affiliate_discount_versions",
      "affiliate_profiles",
      "affiliate_renewal_progress",
      "affiliate_withdrawal_attempts",
      "affiliate_withdrawal_requests",
      "balance_adjustments",
      "balance_mutations",
      "billing_obligations",
      "billing_periods",
      "calendar_authority",
      "calendar_sync_runs",
      "challenge_checkout_items",
      "challenge_checkouts",
      "challenge_daily_profit",
      "challenge_idea_position_evidence",
      "challenge_inventory_reservation_items",
      "challenge_inventory_reservations",
      "challenge_inventory_windows",
      "challenge_model_phase_rules",
      "challenge_model_rule_versions",
      "challenge_models",
      "challenge_order_items",
      "challenge_orders",
      "challenge_phase_attempts",
      "challenge_phases",
      "challenge_products",
      "challenge_profit_aggregates",
      "challenge_reset_orders",
      "challenge_review_requests",
      "challenge_reviews",
      "challenge_scalping_aggregates",
      "challenge_trading_ideas",
      "challenges",
      "competition_audit_events",
      "competition_badges",
      "competition_certificates",
      "competition_corrections",
      "competition_disqualifications",
      "competition_entries",
      "competition_operations",
      "competition_prize_awards",
      "competition_rank_projections",
      "competition_reconciliation_issues",
      "competition_reward_definitions",
      "competition_rule_versions",
      "competitions",
      "coupon_account_sizes",
      "coupon_billing_redemptions",
      "coupon_campaign_audit",
      "coupon_challenge_types",
      "coupon_grants",
      "coupon_redemptions",
      "coupon_reservations",
      "coupons",
      "daily_risk_states",
      "data_erasure_requests",
      "data_export_requests",
      "display_id_counters",
      "drawdown_states",
      "economic_event_revisions",
      "economic_events",
      "email_verification_tokens",
      "engine_risk_continuity_epochs",
      "evaluation_equity_witnesses",
      "evaluation_qualification_reconciliations",
      "evaluation_qualifications",
      "fraud_scan_state",
      "friday_close_attempts",
      "friday_close_intents",
      "funded_account_instances",
      "funded_accounts",
      "funded_mode_selections",
      "funded_news_attempts",
      "funded_news_intents",
      "funded_news_restrictions",
      "funded_resets",
      "funded_risk_policy_adoptions",
      "global_order_halt",
      "idempotency_records",
      "identity_signals",
      "instrument_session_schedules",
      "kyc_cases",
      "kyc_document_access_tokens",
      "kyc_documents",
      "kyc_reviews",
      "kyc_screening_attestations",
      "kyc_submissions",
      "ledger_entries",
      "ledger_transactions",
      "legacy_billing_dispositions",
      "lifecycle_authority_state",
      "manual_news_audit",
      "manual_news_control",
      "manual_news_publications",
      "manual_news_weeks",
      "news_rule_events",
      "news_symbol_mappings",
      "orders",
      "outbox_messages",
      "password_reset_tokens",
      "payment_events",
      "payment_mismatch_reviews",
      "payment_provider_inbox",
      "payment_provider_invoices",
      "payment_reconciliation_attempts",
      "payments",
      "payout_proceed_authorizations",
      "payout_provider_transfers",
      "payout_reconciliation_resolutions",
      "payout_requests",
      "payout_reviews",
      "payout_settlement_evidence",
      "payout_status_events",
      "platform_limits",
      "policy_acceptances",
      "policy_documents",
      "positions",
      "refunds",
      "risk_boundary_captures",
      "risk_boundary_quotes",
      "risk_breaches",
      "risk_flags",
      "risk_warnings",
      "rule_audit_history",
      "scaling_cycles",
      "scaling_generations",
      "scaling_progress",
      "scaling_reviews",
      "scaling_target_operations",
      "security_events",
      "subscription_price_versions",
      "support_agent_permissions",
      "support_agents",
      "support_credentials",
      "support_escalations",
      "support_messages",
      "support_sessions",
      "support_teams",
      "support_tickets",
      "ticket_assignments",
      "ticket_status_events",
      "trade_executions",
      "trader_credentials",
      "trader_profiles",
      "trader_sessions",
      "trading_accounts",
      "users",
      "weekly_affiliate_commissions",
      "weekly_subscriptions",
      "worker_heartbeats",
    ]);

    const appliedMigrations = await testDatabase.client.query<{ count: string }>(
      `SELECT COUNT(*) AS count
         FROM drizzle.__drizzle_migrations`,
      [],
    );

    expect(appliedMigrations.rows[0]?.count).toBe("69");

    const index = await testDatabase.client.query<{ indexdef: string }>(
      `SELECT indexdef
         FROM pg_indexes
        WHERE schemaname = 'public'
          AND indexname = $1`,
      ["outbox_messages_unpublished_idx"],
    );

    expect(index.rows[0]?.indexdef).toBe(
      "CREATE INDEX outbox_messages_unpublished_idx ON public.outbox_messages USING btree (available_at, created_at) WHERE (published_at IS NULL)",
    );
  });

  it("refuses destructive work when current_database() does not match", async () => {
    await expect(
      verifyCurrentDatabase(testDatabase.client, `${testDatabase.databaseName}_other`),
    ).rejects.toThrow("Current database does not match the authorized target");
  });

  it("rejects duplicate display counter namespaces", async () => {
    await testDatabase.client.query(
      `INSERT INTO display_id_counters (namespace, next_value, updated_at)
       VALUES ($1, $2, CURRENT_TIMESTAMP)`,
      ["USER", "1"],
    );

    await expect(
      testDatabase.client.query(
        `INSERT INTO display_id_counters (namespace, next_value, updated_at)
         VALUES ($1, $2, CURRENT_TIMESTAMP)`,
        ["USER", "2"],
      ),
    ).rejects.toMatchObject({ code: "23505" });
  });

  it("allocates the current value and durably increments next_value", async () => {
    await testDatabase.client.query(
      `INSERT INTO display_id_counters (namespace, next_value, updated_at)
       VALUES ($1, $2, CURRENT_TIMESTAMP)`,
      ["FUNDED", "41"],
    );

    const allocated = await withTransaction(testDatabase.client.pool, (transaction) =>
      allocateDisplayNumber(transaction, "FUNDED"),
    );
    const counter = await testDatabase.client.query<{ next_value: string }>(
      "SELECT next_value FROM display_id_counters WHERE namespace = $1",
      ["FUNDED"],
    );

    expect(allocated).toBe(41n);
    expect(counter.rows[0]?.next_value).toBe("42");
  });

  it("serializes concurrent allocations without returning duplicate numbers", async () => {
    await testDatabase.client.query(
      `INSERT INTO display_id_counters (namespace, next_value, updated_at)
       VALUES ($1, $2, CURRENT_TIMESTAMP)`,
      ["TEST_CONCURRENT_ALLOCATION", "100"],
    );

    const allocations = await Promise.all(
      Array.from({ length: 8 }, () =>
        withTransaction(testDatabase.client.pool, (transaction) =>
          allocateDisplayNumber(transaction, "TEST_CONCURRENT_ALLOCATION"),
        ),
      ),
    );
    const counter = await testDatabase.client.query<{ next_value: string }>(
      "SELECT next_value FROM display_id_counters WHERE namespace = $1",
      ["TEST_CONCURRENT_ALLOCATION"],
    );

    expect([...allocations].sort((left, right) => Number(left - right))).toEqual([
      100n,
      101n,
      102n,
      103n,
      104n,
      105n,
      106n,
      107n,
    ]);
    expect(new Set(allocations).size).toBe(8);
    expect(counter.rows[0]?.next_value).toBe("108");
  });

  it("enforces idempotency key uniqueness and the canonical status vocabulary", async () => {
    const insertRecord = (status: string) =>
      testDatabase.client.query(
        `INSERT INTO idempotency_records (
           scope, idempotency_key, request_fingerprint, status, created_at, updated_at
         ) VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
        ["challenge-order", "request-1", "sha256:fixed", status],
      );

    await insertRecord("IN_PROGRESS");
    await expect(insertRecord("COMPLETED")).rejects.toMatchObject({ code: "23505" });
    await expect(
      testDatabase.client.query(
        `INSERT INTO idempotency_records (
           scope, idempotency_key, request_fingerprint, status, created_at, updated_at
         ) VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
        ["challenge-order", "request-2", "sha256:fixed", "UNKNOWN"],
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("enforces outbox required fields and defaults attempt_count", async () => {
    await testDatabase.client.query(
      `INSERT INTO outbox_messages (
         id, event_type, aggregate_type, aggregate_id, payload, created_at, available_at
       ) VALUES ($1, $2, $3, $4, $5::jsonb, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [FIRST_ID, "challenge.created", "challenge", AGGREGATE_ID, '{"version":1}'],
    );

    const saved = await testDatabase.client.query<{ attempt_count: number }>(
      "SELECT attempt_count FROM outbox_messages WHERE id = $1",
      [FIRST_ID],
    );
    expect(saved.rows[0]?.attempt_count).toBe(0);

    await expect(
      testDatabase.client.query(
        `INSERT INTO outbox_messages (
           id, aggregate_type, aggregate_id, payload, created_at, available_at
         ) VALUES ($1, $2, $3, $4::jsonb, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
        ["018f47a4-7f2c-7b10-9f3b-62bba1aa0003", "challenge", AGGREGATE_ID, '{"version":1}'],
      ),
    ).rejects.toMatchObject({ code: "23502" });
  });

  it("commits successful transaction callbacks", async () => {
    await withTransaction(testDatabase.client.pool, async (transaction) => {
      await transaction.query(
        `INSERT INTO display_id_counters (namespace, next_value, updated_at)
         VALUES ($1, $2, CURRENT_TIMESTAMP)`,
        ["PAYMENT", "1"],
      );
    });

    const result = await testDatabase.client.query<{ count: string }>(
      "SELECT COUNT(*) FROM display_id_counters WHERE namespace = $1",
      ["PAYMENT"],
    );
    expect(result.rows[0]?.count).toBe("1");
  });

  it("rolls back failed callbacks and propagates the original error", async () => {
    const originalError = new Error("operation failed");

    await expect(
      withTransaction(testDatabase.client.pool, async (transaction) => {
        await transaction.query(
          `INSERT INTO display_id_counters (namespace, next_value, updated_at)
           VALUES ($1, $2, CURRENT_TIMESTAMP)`,
          ["PAYOUT", "1"],
        );
        throw originalError;
      }),
    ).rejects.toBe(originalError);

    const result = await testDatabase.client.query<{ count: string }>(
      "SELECT COUNT(*) FROM display_id_counters WHERE namespace = $1",
      ["PAYOUT"],
    );
    expect(result.rows[0]?.count).toBe("0");
  });
});
