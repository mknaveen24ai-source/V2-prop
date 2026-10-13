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

const USER_ID = "018f47a4-7f2c-7b10-9f3b-700000000001";
const PRODUCT_ID = "018f47a4-7f2c-7b10-9f3b-700000000002";
const ORDER_ID = "018f47a4-7f2c-7b10-9f3b-700000000003";
const CHALLENGE_ID = "018f47a4-7f2c-7b10-9f3b-700000000004";
const PHASE_ID = "018f47a4-7f2c-7b10-9f3b-700000000005";
const ACCOUNT_ID = "018f47a4-7f2c-7b10-9f3b-700000000006";
const OTHER_ACCOUNT_ID = "018f47a4-7f2c-7b10-9f3b-700000000007";
const ATTEMPT_ID = "018f47a4-7f2c-7b10-9f3b-700000000008";
const MISSING_ID = "018f47a4-7f2c-7b10-9f3b-700000000099";
const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));

function testId(sequence: number): string {
  return `018f47a4-7f2c-7b10-9f3b-${sequence.toString(16).padStart(12, "0")}`;
}

interface AttemptInput {
  id?: string;
  challengePhaseId?: string | null;
  attemptNumber?: string;
  tradingAccountId?: string | null;
  publicAccountId?: string;
  basePublicNumber?: string;
  status?: string;
  version?: string;
}

describe("Day 7 challenge attempt and core risk persistence", () => {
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

  async function insertParents(): Promise<void> {
    await testDatabase.client.query(
      `INSERT INTO users (
         id, display_number, email_normalized, email_original, status, created_at, updated_at
       ) VALUES ($1, 7001, 'day7@example.test', 'day7@example.test', 'ACTIVE',
                 CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [USER_ID],
    );
    await testDatabase.client.query(
      `INSERT INTO challenge_products (
         id, product_version, challenge_type, account_size, base_price, currency, status,
         created_at, updated_at
       ) VALUES ($1, 1, 'TWO_STEP', '100000.00000000', '499.00000000', 'USD', 'ACTIVE',
                 CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [PRODUCT_ID],
    );
    const checkoutId = await insertChallengeCheckoutFixture(testDatabase, {
      userId: USER_ID,
      challengeProductId: PRODUCT_ID,
      productSnapshot: { version: 1 },
      unitBaseAmount: "499.00000000",
      unitFinalAmount: "499.00000000",
      createdAt: new Date(),
    });
    await testDatabase.client.query(
      `INSERT INTO challenge_orders (
         id, public_order_id, checkout_id, user_id, challenge_product_id, product_snapshot, base_amount,
         final_amount, currency, code_application_type, status, created_at, updated_at
       ) VALUES ($1, 'ORD-D7-0001', $2, $3, $4, '{"version":1}'::jsonb, '499.00000000',
                 '499.00000000', 'USD', 'NONE', 'COMPLETED', CURRENT_TIMESTAMP,
                 CURRENT_TIMESTAMP)`,
      [ORDER_ID, checkoutId, USER_ID, PRODUCT_ID],
    );
    await testDatabase.client.query(
      `INSERT INTO challenges (
         id, user_id, challenge_order_id, challenge_type, original_account_size,
         product_version, current_phase_number, status, created_at
       ) VALUES ($1, $2, $3, 'TWO_STEP', '100000.00000000', 1, 1, 'ACTIVE',
                 CURRENT_TIMESTAMP)`,
      [CHALLENGE_ID, USER_ID, ORDER_ID],
    );
    await testDatabase.client.query(
      `INSERT INTO challenge_phases (
         id, challenge_id, phase_number, rule_snapshot, profit_target_pct, status, created_at
       ) VALUES ($1, $2, 1, '{"version":1}'::jsonb, '8.00000000', 'ACTIVE',
                 CURRENT_TIMESTAMP)`,
      [PHASE_ID, CHALLENGE_ID],
    );
    await insertTradingAccount(ACCOUNT_ID, "2S1P000701");
    await insertTradingAccount(OTHER_ACCOUNT_ID, "2S1P000702");
  }

  async function insertTradingAccount(id: string, publicAccountId: string): Promise<void> {
    await testDatabase.client.query(
      `INSERT INTO trading_accounts (
         id, user_id, public_account_id, purpose, currency, starting_balance, balance,
         equity_snapshot, floating_pnl_snapshot, realized_pnl_snapshot, status, rule_snapshot,
         rule_snapshot_version, created_at, updated_at
       ) VALUES ($1, $2, $3, 'CHALLENGE', 'USD', '100000.00000000', '100000.00000000',
                 '100000.00000000', '0.00000000', '0.00000000', 'ACTIVE',
                 '{"version":1}'::jsonb, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [id, USER_ID, publicAccountId],
    );
  }

  async function insertAttempt(input: AttemptInput = {}): Promise<void> {
    await testDatabase.client.query(
      `INSERT INTO challenge_phase_attempts (
         id, challenge_phase_id, attempt_number, trading_account_id, public_account_id,
         base_public_number, status, created_at, version
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, CURRENT_TIMESTAMP, $8)`,
      [
        input.id ?? ATTEMPT_ID,
        input.challengePhaseId === undefined ? PHASE_ID : input.challengePhaseId,
        input.attemptNumber ?? "1",
        input.tradingAccountId === undefined ? ACCOUNT_ID : input.tradingAccountId,
        input.publicAccountId ?? "2S1P000701",
        input.basePublicNumber ?? "701",
        input.status ?? "ACTIVE",
        input.version ?? "0",
      ],
    );
  }

  it("creates exactly seven Day 7 tables with exact columns, types, nullability, and defaults", async () => {
    const tableNames = [
      "account_events",
      "challenge_daily_profit",
      "challenge_phase_attempts",
      "challenge_profit_aggregates",
      "challenge_scalping_aggregates",
      "daily_risk_states",
      "drawdown_states",
    ];
    const tables = await testDatabase.client.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = ANY($1::text[]) ORDER BY table_name`,
      [tableNames],
    );
    expect(tables.rows.map((row) => row.table_name)).toEqual(tableNames);

    const columns = await testDatabase.client.query<{
      table_name: string;
      signature: string;
    }>(
      `SELECT table_name,
              string_agg(column_name || ':' || data_type || ':' || is_nullable, ','
                         ORDER BY ordinal_position) AS signature
         FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = ANY($1::text[])
        GROUP BY table_name ORDER BY table_name`,
      [tableNames],
    );
    expect(columns.rows).toEqual([
      {
        table_name: "account_events",
        signature:
          "id:uuid:NO,trading_account_id:uuid:NO,sequence:bigint:NO,event_type:text:NO,payload:jsonb:NO,occurred_at:timestamp with time zone:NO,created_at:timestamp with time zone:NO",
      },
      {
        table_name: "challenge_daily_profit",
        signature:
          "id:uuid:NO,challenge_phase_attempt_id:uuid:NO,broker_trading_day:date:NO,realized_net_pnl:numeric:NO,trade_count:bigint:NO,updated_at:timestamp with time zone:NO,version:bigint:NO",
      },
      {
        table_name: "challenge_phase_attempts",
        signature:
          "id:uuid:NO,challenge_phase_id:uuid:NO,attempt_number:integer:NO,trading_account_id:uuid:NO,public_account_id:text:NO,base_public_number:bigint:NO,started_at:timestamp with time zone:YES,deadline_at:timestamp with time zone:YES,status:text:NO,failure_reason:text:YES,created_at:timestamp with time zone:NO,completed_at:timestamp with time zone:YES,failed_at:timestamp with time zone:YES,version:bigint:NO",
      },
      {
        table_name: "challenge_profit_aggregates",
        signature:
          "challenge_phase_attempt_id:uuid:NO,total_net_profit:numeric:NO,highest_profitable_day:numeric:NO,consistency_pct:numeric:YES,updated_at:timestamp with time zone:NO,version:bigint:NO",
      },
      {
        table_name: "challenge_scalping_aggregates",
        signature:
          "challenge_phase_attempt_id:uuid:NO,scalping_realized_net_profit:numeric:NO,total_net_profit:numeric:NO,scalping_pct:numeric:YES,completion_hold:boolean:NO,updated_at:timestamp with time zone:NO,version:bigint:NO",
      },
      {
        table_name: "daily_risk_states",
        signature:
          "id:uuid:NO,trading_account_id:uuid:NO,broker_trading_day:date:NO,reference_balance:numeric:NO,reference_equity:numeric:YES,daily_reference:numeric:NO,daily_floor:numeric:NO,reference_source:text:NO,captured_at:timestamp with time zone:NO,rule_snapshot_version:integer:NO,provenance:text:NO,balance_version:bigint:YES,boundary_capture_id:uuid:YES,equity_evidence:text:NO,quote_evidence:jsonb:YES",
      },
      {
        table_name: "drawdown_states",
        signature:
          "trading_account_id:uuid:NO,drawdown_type:text:NO,highest_balance:numeric:YES,reference_balance:numeric:YES,current_floor:numeric:NO,rule_percent:numeric:NO,updated_at:timestamp with time zone:NO,version:bigint:NO",
      },
    ]);

    const defaults = await testDatabase.client.query<{ key: string; column_default: string }>(
      `SELECT table_name || '.' || column_name AS key, column_default
         FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = ANY($1::text[])
          AND column_default IS NOT NULL
        ORDER BY key`,
      [tableNames],
    );
    expect(defaults.rows).toEqual([
      { key: "challenge_daily_profit.trade_count", column_default: "0" },
      { key: "challenge_daily_profit.version", column_default: "0" },
      { key: "challenge_phase_attempts.version", column_default: "0" },
      { key: "challenge_profit_aggregates.highest_profitable_day", column_default: "0" },
      { key: "challenge_profit_aggregates.total_net_profit", column_default: "0" },
      { key: "challenge_profit_aggregates.version", column_default: "0" },
      { key: "challenge_scalping_aggregates.completion_hold", column_default: "false" },
      { key: "challenge_scalping_aggregates.scalping_realized_net_profit", column_default: "0" },
      { key: "challenge_scalping_aggregates.total_net_profit", column_default: "0" },
      { key: "challenge_scalping_aggregates.version", column_default: "0" },
      { key: "daily_risk_states.equity_evidence", column_default: "'UNAVAILABLE'::text" },
      { key: "daily_risk_states.provenance", column_default: "'LEGACY_UNVERIFIED'::text" },
      { key: "drawdown_states.version", column_default: "0" },
    ]);
  });

  it("records exact numeric precision and all nine required NO ACTION foreign keys", async () => {
    const numeric = await testDatabase.client.query<{
      key: string;
      numeric_precision: number;
      numeric_scale: number;
    }>(
      `SELECT table_name || '.' || column_name AS key, numeric_precision, numeric_scale
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = ANY($1::text[]) AND data_type = 'numeric'
        ORDER BY key`,
      [
        [
          "challenge_daily_profit",
          "challenge_profit_aggregates",
          "challenge_scalping_aggregates",
          "daily_risk_states",
          "drawdown_states",
        ],
      ],
    );
    const moneyKeys = new Set([
      "challenge_daily_profit.realized_net_pnl",
      "challenge_profit_aggregates.highest_profitable_day",
      "challenge_profit_aggregates.total_net_profit",
      "challenge_scalping_aggregates.scalping_realized_net_profit",
      "challenge_scalping_aggregates.total_net_profit",
      "daily_risk_states.daily_floor",
      "daily_risk_states.daily_reference",
      "daily_risk_states.reference_balance",
      "daily_risk_states.reference_equity",
      "drawdown_states.current_floor",
      "drawdown_states.highest_balance",
      "drawdown_states.reference_balance",
    ]);
    expect(numeric.rows).toHaveLength(15);
    for (const row of numeric.rows) {
      expect([row.numeric_precision, row.numeric_scale]).toEqual(
        moneyKeys.has(row.key) ? [24, 8] : [12, 8],
      );
    }

    const foreignKeys = await testDatabase.client.query<{
      key: string;
      foreign_table: string;
      delete_rule: string;
      update_rule: string;
      is_nullable: string;
    }>(
      `SELECT tc.table_name || '.' || kcu.column_name AS key,
              ccu.table_name AS foreign_table, rc.delete_rule, rc.update_rule, col.is_nullable
         FROM information_schema.table_constraints tc
         JOIN information_schema.key_column_usage kcu
           ON kcu.constraint_schema = tc.constraint_schema AND kcu.constraint_name = tc.constraint_name
         JOIN information_schema.constraint_column_usage ccu
           ON ccu.constraint_schema = tc.constraint_schema AND ccu.constraint_name = tc.constraint_name
         JOIN information_schema.referential_constraints rc
           ON rc.constraint_schema = tc.constraint_schema AND rc.constraint_name = tc.constraint_name
         JOIN information_schema.columns col
           ON col.table_schema = tc.table_schema AND col.table_name = tc.table_name
          AND col.column_name = kcu.column_name
        WHERE tc.constraint_schema = 'public' AND tc.constraint_type = 'FOREIGN KEY'
          AND tc.table_name = ANY($1::text[]) ORDER BY key`,
      [
        [
          "account_events",
          "challenge_daily_profit",
          "challenge_phase_attempts",
          "challenge_profit_aggregates",
          "challenge_scalping_aggregates",
          "daily_risk_states",
          "drawdown_states",
        ],
      ],
    );
    expect(foreignKeys.rows).toEqual([
      {
        key: "account_events.trading_account_id",
        foreign_table: "trading_accounts",
        delete_rule: "NO ACTION",
        update_rule: "NO ACTION",
        is_nullable: "NO",
      },
      {
        key: "challenge_daily_profit.challenge_phase_attempt_id",
        foreign_table: "challenge_phase_attempts",
        delete_rule: "NO ACTION",
        update_rule: "NO ACTION",
        is_nullable: "NO",
      },
      {
        key: "challenge_phase_attempts.challenge_phase_id",
        foreign_table: "challenge_phases",
        delete_rule: "NO ACTION",
        update_rule: "NO ACTION",
        is_nullable: "NO",
      },
      {
        key: "challenge_phase_attempts.trading_account_id",
        foreign_table: "trading_accounts",
        delete_rule: "NO ACTION",
        update_rule: "NO ACTION",
        is_nullable: "NO",
      },
      {
        key: "challenge_profit_aggregates.challenge_phase_attempt_id",
        foreign_table: "challenge_phase_attempts",
        delete_rule: "NO ACTION",
        update_rule: "NO ACTION",
        is_nullable: "NO",
      },
      {
        key: "challenge_scalping_aggregates.challenge_phase_attempt_id",
        foreign_table: "challenge_phase_attempts",
        delete_rule: "NO ACTION",
        update_rule: "NO ACTION",
        is_nullable: "NO",
      },
      {
        key: "daily_risk_states.boundary_capture_id",
        foreign_table: "risk_boundary_captures",
        delete_rule: "NO ACTION",
        update_rule: "NO ACTION",
        is_nullable: "YES",
      },
      {
        key: "daily_risk_states.trading_account_id",
        foreign_table: "trading_accounts",
        delete_rule: "NO ACTION",
        update_rule: "NO ACTION",
        is_nullable: "NO",
      },
      {
        key: "drawdown_states.trading_account_id",
        foreign_table: "trading_accounts",
        delete_rule: "NO ACTION",
        update_rule: "NO ACTION",
        is_nullable: "NO",
      },
    ]);
  });

  it("has only the canonical Day 7 physical indexes", async () => {
    const indexes = await testDatabase.client.query<{ key: string; indexdef: string }>(
      `SELECT tablename || '.' || indexname AS key, indexdef
         FROM pg_indexes
        WHERE schemaname = 'public' AND tablename = ANY($1::text[])
        ORDER BY key`,
      [
        [
          "account_events",
          "challenge_daily_profit",
          "challenge_phase_attempts",
          "challenge_profit_aggregates",
          "challenge_scalping_aggregates",
          "daily_risk_states",
          "drawdown_states",
        ],
      ],
    );
    expect(indexes.rows.map((row) => row.key)).toEqual([
      "account_events.account_events_account_sequence_unique",
      "account_events.account_events_pkey",
      "challenge_daily_profit.challenge_daily_profit_attempt_broker_day_unique",
      "challenge_daily_profit.challenge_daily_profit_pkey",
      "challenge_phase_attempts.challenge_phase_attempts_phase_attempt_unique",
      "challenge_phase_attempts.challenge_phase_attempts_pkey",
      "challenge_phase_attempts.challenge_phase_attempts_public_account_id_unique",
      "challenge_phase_attempts.challenge_phase_attempts_status_deadline_idx",
      "challenge_phase_attempts.challenge_phase_attempts_trading_account_id_unique",
      "challenge_profit_aggregates.challenge_profit_aggregates_pkey",
      "challenge_scalping_aggregates.challenge_scalping_aggregates_pkey",
      "daily_risk_states.daily_risk_states_account_broker_day_unique",
      "daily_risk_states.daily_risk_states_pkey",
      "drawdown_states.drawdown_states_pkey",
    ]);
    expect(indexes.rows.find((row) => row.key.endsWith("status_deadline_idx"))?.indexdef).toContain(
      "(status, deadline_at)",
    );
    expect(indexes.rows.every((row) => !row.indexdef.includes("DESC"))).toBe(true);
  });

  it("records the exact primary, unique, and CHECK constraint sets in PostgreSQL catalogs", async () => {
    const tableNames = [
      "account_events",
      "challenge_daily_profit",
      "challenge_phase_attempts",
      "challenge_profit_aggregates",
      "challenge_scalping_aggregates",
      "daily_risk_states",
      "drawdown_states",
    ];
    const keys = await testDatabase.client.query<{ key: string }>(
      `SELECT table_row.relname || '.' || constraint_row.conname || ':' || constraint_row.contype::text AS key
         FROM pg_constraint AS constraint_row
         JOIN pg_class AS table_row ON table_row.oid = constraint_row.conrelid
         JOIN pg_namespace AS namespace_row ON namespace_row.oid = table_row.relnamespace
        WHERE namespace_row.nspname = 'public' AND table_row.relname = ANY($1::text[])
          AND constraint_row.contype IN ('p', 'u')
        ORDER BY key`,
      [tableNames],
    );
    expect(keys.rows.map((row) => row.key)).toEqual([
      "account_events.account_events_account_sequence_unique:u",
      "account_events.account_events_pkey:p",
      "challenge_daily_profit.challenge_daily_profit_attempt_broker_day_unique:u",
      "challenge_daily_profit.challenge_daily_profit_pkey:p",
      "challenge_phase_attempts.challenge_phase_attempts_phase_attempt_unique:u",
      "challenge_phase_attempts.challenge_phase_attempts_pkey:p",
      "challenge_phase_attempts.challenge_phase_attempts_public_account_id_unique:u",
      "challenge_phase_attempts.challenge_phase_attempts_trading_account_id_unique:u",
      "challenge_profit_aggregates.challenge_profit_aggregates_pkey:p",
      "challenge_scalping_aggregates.challenge_scalping_aggregates_pkey:p",
      "daily_risk_states.daily_risk_states_account_broker_day_unique:u",
      "daily_risk_states.daily_risk_states_pkey:p",
      "drawdown_states.drawdown_states_pkey:p",
    ]);

    const checks = await testDatabase.client.query<{
      constraint_name: string;
      definition: string;
    }>(
      `SELECT constraint_row.conname AS constraint_name,
              pg_get_constraintdef(constraint_row.oid, true) AS definition
         FROM pg_constraint AS constraint_row
         JOIN pg_class AS table_row ON table_row.oid = constraint_row.conrelid
         JOIN pg_namespace AS namespace_row ON namespace_row.oid = table_row.relnamespace
        WHERE namespace_row.nspname = 'public' AND table_row.relname = ANY($1::text[])
          AND constraint_row.contype = 'c'
        ORDER BY constraint_name`,
      [tableNames],
    );
    expect(checks.rows.map((row) => row.constraint_name)).toEqual([
      "account_events_sequence_check",
      "challenge_daily_profit_trade_count_check",
      "challenge_daily_profit_version_check",
      "challenge_phase_attempts_attempt_number_check",
      "challenge_phase_attempts_base_public_number_check",
      "challenge_phase_attempts_status_check",
      "challenge_phase_attempts_version_check",
      "challenge_profit_aggregates_consistency_check",
      "challenge_profit_aggregates_highest_profitable_day_check",
      "challenge_profit_aggregates_version_check",
      "challenge_scalping_aggregates_percentage_check",
      "challenge_scalping_aggregates_version_check",
      "daily_risk_states_evidence_check",
      "daily_risk_states_provenance_check",
      "daily_risk_states_reference_source_check",
      "daily_risk_states_rule_snapshot_version_check",
      "drawdown_states_drawdown_type_check",
      "drawdown_states_rule_percent_check",
      "drawdown_states_subtype_check",
      "drawdown_states_version_check",
    ]);
    const definitions = new Map(
      checks.rows.map((row) => [row.constraint_name, row.definition] as const),
    );
    expect(definitions.get("challenge_phase_attempts_status_check")).toContain(
      "PENDING_ADMIN_REVIEW",
    );
    expect(definitions.get("challenge_phase_attempts_status_check")).not.toContain(
      "PAYMENT_PENDING",
    );
    expect(definitions.get("daily_risk_states_reference_source_check")).toContain(
      "STARTING_BALANCE",
    );
    expect(definitions.get("drawdown_states_subtype_check")).toContain(
      "highest_balance IS NOT NULL",
    );
    expect(definitions.get("challenge_profit_aggregates_consistency_check")).toContain(
      "consistency_pct >= 0",
    );
    expect(definitions.get("challenge_scalping_aggregates_percentage_check")).not.toMatch(
      /scalping_pct\s*[<>]=?/,
    );
  });

  it("enforces attempt FKs, status vocabulary, ranges, defaults, and uniqueness", async () => {
    await insertParents();
    for (const [index, status] of [
      "PENDING",
      "ACTIVE",
      "PENDING_ADMIN_REVIEW",
      "HELD",
      "RESET_PENDING",
      "PASSED",
      "FAILED",
      "EXPIRED",
    ].entries()) {
      await insertAttempt({ id: testId(0x710 + index), status });
      await testDatabase.client.query("DELETE FROM challenge_phase_attempts", []);
    }

    for (const status of ["PAYMENT_PENDING", "PENDING_ACTIVATION", "UNKNOWN"]) {
      await expect(insertAttempt({ status })).rejects.toMatchObject({ code: "23514" });
    }
    await expect(insertAttempt({ challengePhaseId: MISSING_ID })).rejects.toMatchObject({
      code: "23503",
    });
    await expect(insertAttempt({ tradingAccountId: MISSING_ID })).rejects.toMatchObject({
      code: "23503",
    });
    await expect(insertAttempt({ challengePhaseId: null })).rejects.toMatchObject({
      code: "23502",
    });
    await expect(insertAttempt({ tradingAccountId: null })).rejects.toMatchObject({
      code: "23502",
    });
    await expect(insertAttempt({ attemptNumber: "0" })).rejects.toMatchObject({ code: "23514" });
    await expect(insertAttempt({ basePublicNumber: "0" })).rejects.toMatchObject({ code: "23514" });
    await expect(insertAttempt({ version: "-1" })).rejects.toMatchObject({ code: "23514" });

    await insertAttempt();
    const saved = await testDatabase.client.query<{ version: string }>(
      "SELECT version FROM challenge_phase_attempts WHERE id = $1",
      [ATTEMPT_ID],
    );
    expect(saved.rows[0]?.version).toBe("0");
    await expect(
      insertAttempt({ id: testId(0x720), attemptNumber: "2", publicAccountId: "2S1P000701-R1" }),
    ).rejects.toMatchObject({ code: "23505" });
    await expect(
      insertAttempt({
        id: testId(0x721),
        tradingAccountId: OTHER_ACCOUNT_ID,
        publicAccountId: "2S1P000702",
      }),
    ).rejects.toMatchObject({ code: "23505" });
    await expect(
      insertAttempt({
        id: testId(0x722),
        tradingAccountId: OTHER_ACCOUNT_ID,
        attemptNumber: "2",
        publicAccountId: "2S1P000701",
      }),
    ).rejects.toMatchObject({ code: "23505" });
    await expect(
      testDatabase.client.query("DELETE FROM challenge_phases WHERE id = $1", [PHASE_ID]),
    ).rejects.toMatchObject({ code: "23503" });
  });

  it("keeps account events extensible, JSONB-backed, account-local, and constrained", async () => {
    await insertParents();
    const insertEvent = (
      id: string,
      accountId: string | null,
      sequence: string,
      eventType: string,
    ) =>
      testDatabase.client.query(
        `INSERT INTO account_events (
           id, trading_account_id, sequence, event_type, payload, occurred_at, created_at
         ) VALUES ($1, $2, $3, $4, '{"schemaVersion":1,"arbitrary":true}'::jsonb,
                   CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
        [id, accountId, sequence, eventType],
      );
    await insertEvent(testId(0x730), ACCOUNT_ID, "1", "ACCOUNT_ACTIVATED");
    await insertEvent(testId(0x731), ACCOUNT_ID, "3", "FUTURE_CUSTOM_EVENT");
    await insertEvent(testId(0x732), OTHER_ACCOUNT_ID, "1", "POSITION_CLOSED");
    await expect(insertEvent(testId(0x733), ACCOUNT_ID, "1", "DUPLICATE")).rejects.toMatchObject({
      code: "23505",
    });
    await expect(
      insertEvent(testId(0x734), ACCOUNT_ID, "0", "INVALID_SEQUENCE"),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      insertEvent(testId(0x735), MISSING_ID, "1", "MISSING_ACCOUNT"),
    ).rejects.toMatchObject({ code: "23503" });
    await expect(insertEvent(testId(0x736), null, "1", "NULL_ACCOUNT")).rejects.toMatchObject({
      code: "23502",
    });
    await expect(
      testDatabase.client.query(
        `INSERT INTO account_events (
           id, trading_account_id, sequence, event_type, payload, occurred_at, created_at
         ) VALUES ($1, $2, 4, 'NULL_PAYLOAD', NULL, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
        [testId(0x737), ACCOUNT_ID],
      ),
    ).rejects.toMatchObject({ code: "23502" });
    const eventTypeChecks = await testDatabase.client.query<{ count: string }>(
      `SELECT COUNT(*) AS count FROM pg_constraint
        WHERE conrelid = 'account_events'::regclass AND contype = 'c'
          AND pg_get_constraintdef(oid) ILIKE '%event_type%'`,
      [],
    );
    expect(eventTypeChecks.rows[0]?.count).toBe("0");
  });

  it("persists immutable broker-day risk references as exact decimal strings", async () => {
    await insertParents();
    const insertRisk = (
      id: string,
      accountId: string,
      day: string,
      source: string,
      ruleVersion = 1,
    ) =>
      testDatabase.client.query(
        `INSERT INTO daily_risk_states (
           id, trading_account_id, broker_trading_day, reference_balance, reference_equity,
           daily_reference, daily_floor, reference_source, captured_at, rule_snapshot_version
         ) VALUES ($1, $2, $3, '-1234567890123456.12345678', '1234567890123456.87654321',
                   '-0.00000001', '-9999999999999999.99999999', $4, CURRENT_TIMESTAMP, $5)`,
        [id, accountId, day, source, ruleVersion],
      );
    await insertRisk(testId(0x740), ACCOUNT_ID, "2026-08-30", "STARTING_BALANCE");
    await insertRisk(testId(0x741), ACCOUNT_ID, "2026-08-31", "EOD_MAX");
    await insertRisk(testId(0x742), OTHER_ACCOUNT_ID, "2026-08-30", "EOD_MAX");
    const saved = await testDatabase.client.query<{
      reference_balance: string;
      reference_equity: string;
      daily_reference: string;
      daily_floor: string;
    }>(
      `SELECT reference_balance, reference_equity, daily_reference, daily_floor
         FROM daily_risk_states WHERE id = $1`,
      [testId(0x740)],
    );
    expect(saved.rows[0]).toEqual({
      reference_balance: "-1234567890123456.12345678",
      reference_equity: "1234567890123456.87654321",
      daily_reference: "-0.00000001",
      daily_floor: "-9999999999999999.99999999",
    });
    await expect(
      insertRisk(testId(0x743), ACCOUNT_ID, "2026-08-30", "EOD_MAX"),
    ).rejects.toMatchObject({ code: "23505" });
    await expect(
      insertRisk(testId(0x744), ACCOUNT_ID, "2026-09-01", "UTC_MIDNIGHT"),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      insertRisk(testId(0x745), ACCOUNT_ID, "2026-09-01", "EOD_MAX", 0),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      insertRisk(testId(0x746), MISSING_ID, "2026-09-01", "EOD_MAX"),
    ).rejects.toMatchObject({ code: "23503" });
  });

  it("enforces drawdown variants, percentage bounds, signed decimals, and version", async () => {
    await insertParents();
    const insertDrawdown = (
      accountId: string,
      type: string,
      highest: string | null,
      reference: string | null,
      percent = "4.12345678",
      version = "0",
    ) =>
      testDatabase.client.query(
        `INSERT INTO drawdown_states (
         trading_account_id, drawdown_type, highest_balance, reference_balance, current_floor,
         rule_percent, updated_at, version
       ) VALUES ($1, $2, $3, $4, '-9999999999999999.99999999', $5, CURRENT_TIMESTAMP, $6)`,
        [accountId, type, highest, reference, percent, version],
      );
    await insertDrawdown(ACCOUNT_ID, "TRAILING_BALANCE", "-1234567890123456.12345678", null);
    await insertDrawdown(
      OTHER_ACCOUNT_ID,
      "STATIC",
      null,
      "-1234567890123456.87654321",
      "100.00000000",
    );
    const saved = await testDatabase.client.query<{
      highest_balance: string;
      current_floor: string;
      rule_percent: string;
    }>(
      "SELECT highest_balance, current_floor, rule_percent FROM drawdown_states WHERE trading_account_id = $1",
      [ACCOUNT_ID],
    );
    expect(saved.rows[0]).toEqual({
      highest_balance: "-1234567890123456.12345678",
      current_floor: "-9999999999999999.99999999",
      rule_percent: "4.12345678",
    });
    await testDatabase.client.query("DELETE FROM drawdown_states", []);
    const invalidVariants: Array<[string, string | null, string | null]> = [
      ["TRAILING_BALANCE", null, null],
      ["TRAILING_BALANCE", "1.00000000", "1.00000000"],
      ["STATIC", null, null],
      ["STATIC", "1.00000000", "1.00000000"],
      ["UNKNOWN", "1.00000000", null],
    ];
    for (const [type, highest, reference] of invalidVariants) {
      await expect(insertDrawdown(ACCOUNT_ID, type, highest, reference)).rejects.toMatchObject({
        code: "23514",
      });
    }
    await expect(
      insertDrawdown(ACCOUNT_ID, "TRAILING_BALANCE", "1", null, "0"),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      insertDrawdown(ACCOUNT_ID, "TRAILING_BALANCE", "1", null, "100.00000001"),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      insertDrawdown(ACCOUNT_ID, "TRAILING_BALANCE", "1", null, "4", "-1"),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("persists signed daily profit with exact grain, defaults, and constraints", async () => {
    await insertParents();
    await insertAttempt();
    const insertDaily = (
      id: string,
      attemptId: string,
      day: string,
      pnl: string,
      count = "0",
      version = "0",
    ) =>
      testDatabase.client.query(
        `INSERT INTO challenge_daily_profit (
           id, challenge_phase_attempt_id, broker_trading_day, realized_net_pnl, trade_count,
           updated_at, version
         ) VALUES ($1, $2, $3, $4, $5, CURRENT_TIMESTAMP, $6)`,
        [id, attemptId, day, pnl, count, version],
      );
    await insertDaily(testId(0x750), ATTEMPT_ID, "2026-08-30", "-1234567890123456.12345678");
    const saved = await testDatabase.client.query<{
      realized_net_pnl: string;
      trade_count: string;
      version: string;
    }>("SELECT realized_net_pnl, trade_count, version FROM challenge_daily_profit WHERE id = $1", [
      testId(0x750),
    ]);
    expect(saved.rows[0]).toEqual({
      realized_net_pnl: "-1234567890123456.12345678",
      trade_count: "0",
      version: "0",
    });
    await expect(insertDaily(testId(0x751), ATTEMPT_ID, "2026-08-30", "1")).rejects.toMatchObject({
      code: "23505",
    });
    await expect(insertDaily(testId(0x752), MISSING_ID, "2026-08-31", "1")).rejects.toMatchObject({
      code: "23503",
    });
    await expect(
      insertDaily(testId(0x753), ATTEMPT_ID, "2026-08-31", "1", "-1"),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      insertDaily(testId(0x754), ATTEMPT_ID, "2026-08-31", "1", "0", "-1"),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("enforces profit aggregate null semantics while preserving signed and over-100 values", async () => {
    await insertParents();
    await insertAttempt();
    const insertAggregate = (total: string, highest: string, pct: string | null, version = "0") =>
      testDatabase.client.query(
        `INSERT INTO challenge_profit_aggregates (
           challenge_phase_attempt_id, total_net_profit, highest_profitable_day,
           consistency_pct, updated_at, version
         ) VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP, $5)`,
        [ATTEMPT_ID, total, highest, pct, version],
      );
    await insertAggregate("1234567890123456.12345678", "9999999999999999.99999999", "123.12345678");
    const saved = await testDatabase.client.query<{
      total_net_profit: string;
      highest_profitable_day: string;
      consistency_pct: string;
    }>(
      "SELECT total_net_profit, highest_profitable_day, consistency_pct FROM challenge_profit_aggregates WHERE challenge_phase_attempt_id = $1",
      [ATTEMPT_ID],
    );
    expect(saved.rows[0]).toEqual({
      total_net_profit: "1234567890123456.12345678",
      highest_profitable_day: "9999999999999999.99999999",
      consistency_pct: "123.12345678",
    });
    await testDatabase.client.query("DELETE FROM challenge_profit_aggregates", []);
    await insertAggregate("-1.00000000", "0.00000000", null);
    await testDatabase.client.query("DELETE FROM challenge_profit_aggregates", []);
    for (const [total, highest, pct, version] of [
      ["0", "0", "0", "0"],
      ["1", "0", null, "0"],
      ["1", "0", "-0.00000001", "0"],
      ["1", "-0.00000001", "1", "0"],
      ["1", "0", "1", "-1"],
    ] as const) {
      await expect(insertAggregate(total, highest, pct, version)).rejects.toMatchObject({
        code: "23514",
      });
    }
  });

  it("enforces scalping aggregate null semantics and preserves signed unrestricted percentages", async () => {
    await insertParents();
    await insertAttempt();
    const insertAggregate = (scalping: string, total: string, pct: string | null, version = "0") =>
      testDatabase.client.query(
        `INSERT INTO challenge_scalping_aggregates (
           challenge_phase_attempt_id, scalping_realized_net_profit, total_net_profit,
           scalping_pct, updated_at, version
         ) VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP, $5)`,
        [ATTEMPT_ID, scalping, total, pct, version],
      );
    await insertAggregate(
      "-1234567890123456.12345678",
      "1234567890123456.87654321",
      "-123.12345678",
    );
    const saved = await testDatabase.client.query<{
      scalping_realized_net_profit: string;
      total_net_profit: string;
      scalping_pct: string;
      completion_hold: boolean;
      version: string;
    }>(
      `SELECT scalping_realized_net_profit, total_net_profit, scalping_pct, completion_hold, version
         FROM challenge_scalping_aggregates WHERE challenge_phase_attempt_id = $1`,
      [ATTEMPT_ID],
    );
    expect(saved.rows[0]).toEqual({
      scalping_realized_net_profit: "-1234567890123456.12345678",
      total_net_profit: "1234567890123456.87654321",
      scalping_pct: "-123.12345678",
      completion_hold: false,
      version: "0",
    });
    await testDatabase.client.query("DELETE FROM challenge_scalping_aggregates", []);
    await insertAggregate("1", "1", "1000.00000000");
    await testDatabase.client.query("DELETE FROM challenge_scalping_aggregates", []);
    await insertAggregate("-1", "-1", null);
    await testDatabase.client.query("DELETE FROM challenge_scalping_aggregates", []);
    for (const [total, pct, version] of [
      ["0", "0", "0"],
      ["1", null, "0"],
      ["1", "1", "-1"],
    ] as const) {
      await expect(insertAggregate("1", total, pct, version)).rejects.toMatchObject({
        code: "23514",
      });
    }
  });
});
