import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
} from "./test-utils/index.js";
import type { IsolatedTestDatabase } from "./test-utils/index.js";

const USER_ID = "018f47a4-7f2c-7b10-9f3b-000000000001";
const ACCOUNT_ID = "018f47a4-7f2c-7b10-9f3b-000000000002";
const ORDER_ID = "018f47a4-7f2c-7b10-9f3b-000000000003";
const POSITION_ID = "018f47a4-7f2c-7b10-9f3b-000000000004";
const EXECUTION_ID = "018f47a4-7f2c-7b10-9f3b-000000000005";
const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));

function testId(sequence: number): string {
  return `018f47a4-7f2c-7b10-9f3b-${sequence.toString(16).padStart(12, "0")}`;
}

interface TradingAccountInput {
  id?: string;
  publicAccountId?: string;
  purpose?: string;
  currency?: string;
  startingBalance?: string;
  balance?: string;
  equitySnapshot?: string;
  floatingPnlSnapshot?: string;
  realizedPnlSnapshot?: string;
  usedMarginSnapshot?: string;
  status?: string;
  ruleSnapshotVersion?: number;
  version?: string;
  userId?: string | null;
}

interface OrderInput {
  id?: string;
  tradingAccountId?: string | null;
  clientCommandId?: string;
  orderType?: string;
  side?: string;
  requestedVolume?: string;
  requestedPrice?: string | null;
  stopLoss?: string | null;
  takeProfit?: string | null;
  status?: string;
  version?: string;
}

interface PositionInput {
  id?: string;
  tradingAccountId?: string | null;
  symbol?: string;
  side?: string;
  initialVolume?: string;
  openVolume?: string;
  entryPrice?: string;
  stopLoss?: string | null;
  takeProfit?: string | null;
  closedAt?: string | null;
  status?: string;
  version?: string;
}

interface ExecutionInput {
  id?: string;
  tradingAccountId?: string | null;
  orderId?: string | null;
  positionId?: string | null;
  executionType?: string;
  side?: string;
  volume?: string;
  rawProviderBid?: string | null;
  rawProviderAsk?: string | null;
  effectiveBid?: string | null;
  effectiveAsk?: string | null;
  spreadMarkupPoints?: string;
  slippageCategory?: string | null;
  slippagePoints?: string;
  baseExecutionPrice?: string | null;
  executionPrice?: string;
  requiredMargin?: string | null;
  commission?: string;
  swap?: string;
  grossRealizedPnl?: string | null;
  netRealizedPnl?: string | null;
  provider?: string | null;
  providerReference?: string | null;
}

describe("Day 6 trading persistence", () => {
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
  }, 30_000);

  it("leaves legacy close reasons nullable and constrains all future reasons", async () => {
    const result = await testDatabase.client.query<{
      is_nullable: string;
      column_default: string | null;
    }>(
      "SELECT is_nullable,column_default FROM information_schema.columns WHERE table_name='trade_executions' AND column_name='close_reason'",
      [],
    );
    expect(result.rows).toEqual([{ is_nullable: "YES", column_default: null }]);
    const constraint = await testDatabase.client.query<{ definition: string }>(
      "SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conname='trade_executions_close_reason_check'",
      [],
    );
    for (const reason of [
      "MANUAL",
      "STOP_LOSS",
      "TAKE_PROFIT",
      "BREACH_LIQUIDATION",
      "NEWS_WINDOW",
      "COMPETITION_END",
      "FRIDAY_SESSION_CLOSE",
      "SUBSCRIPTION_EXPIRY",
      "EVALUATION_QUALIFICATION",
      "ACCOUNT_TERMINATION",
    ])
      expect(constraint.rows[0]?.definition).toContain(reason);
  });
  async function insertUser(): Promise<void> {
    await testDatabase.client.query(
      `INSERT INTO users (
         id, display_number, email_normalized, email_original, status, created_at, updated_at
       ) VALUES ($1, 6001, 'trader@example.com', 'trader@example.com', 'ACTIVE',
                 CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [USER_ID],
    );
  }

  async function insertTradingAccount(input: TradingAccountInput = {}): Promise<void> {
    await testDatabase.client.query(
      `INSERT INTO trading_accounts (
         id, user_id, public_account_id, purpose, currency, starting_balance, balance,
         equity_snapshot, floating_pnl_snapshot, realized_pnl_snapshot, used_margin_snapshot,
         status, rule_snapshot, rule_snapshot_version, created_at, updated_at, version
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
         '{"maxDailyLossPct":"5.00000000"}'::jsonb, $13, CURRENT_TIMESTAMP,
         CURRENT_TIMESTAMP, $14
       )`,
      [
        input.id ?? ACCOUNT_ID,
        input.userId === undefined ? USER_ID : input.userId,
        input.publicAccountId ?? "PF-TRADING-0001",
        input.purpose ?? "CHALLENGE",
        input.currency ?? "USD",
        input.startingBalance ?? "100000.12345678",
        input.balance ?? "-100.00000001",
        input.equitySnapshot ?? "-200.00000002",
        input.floatingPnlSnapshot ?? "-300.00000003",
        input.realizedPnlSnapshot ?? "-400.00000004",
        input.usedMarginSnapshot ?? "0.00000000",
        input.status ?? "ACTIVE",
        input.ruleSnapshotVersion ?? 1,
        input.version ?? "0",
      ],
    );
  }

  async function insertOrder(input: OrderInput = {}): Promise<void> {
    await testDatabase.client.query(
      `INSERT INTO orders (
         id, trading_account_id, client_command_id, order_type, side, symbol,
         requested_volume, requested_price, stop_loss, take_profit, status, created_at, version
       ) VALUES ($1, $2, $3, $4, $5, 'EURUSD', $6, $7, $8, $9, $10,
                 CURRENT_TIMESTAMP, $11)`,
      [
        input.id ?? ORDER_ID,
        input.tradingAccountId === undefined ? ACCOUNT_ID : input.tradingAccountId,
        input.clientCommandId ?? "command-1",
        input.orderType ?? "LIMIT",
        input.side ?? "BUY",
        input.requestedVolume ?? "1.12345678",
        input.requestedPrice === undefined ? "1.12345678" : input.requestedPrice,
        input.stopLoss === undefined ? "1.10000001" : input.stopLoss,
        input.takeProfit === undefined ? "1.20000002" : input.takeProfit,
        input.status ?? "PENDING",
        input.version ?? "0",
      ],
    );
  }

  async function insertPosition(input: PositionInput = {}): Promise<void> {
    await testDatabase.client.query(
      `INSERT INTO positions (
         id, trading_account_id, symbol, side, initial_volume, open_volume, entry_price,
         stop_loss, take_profit, opened_at, closed_at, status, version
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, CURRENT_TIMESTAMP,
                 $10::timestamptz, $11, $12)`,
      [
        input.id ?? POSITION_ID,
        input.tradingAccountId === undefined ? ACCOUNT_ID : input.tradingAccountId,
        input.symbol ?? "EURUSD",
        input.side ?? "BUY",
        input.initialVolume ?? "2.12345678",
        input.openVolume ?? "1.12345678",
        input.entryPrice ?? "1.12345678",
        input.stopLoss === undefined ? "1.10000001" : input.stopLoss,
        input.takeProfit === undefined ? "1.20000002" : input.takeProfit,
        input.closedAt ?? null,
        input.status ?? "OPEN",
        input.version ?? "0",
      ],
    );
  }

  async function insertExecution(input: ExecutionInput = {}): Promise<void> {
    await testDatabase.client.query(
      `INSERT INTO trade_executions (
         id, trading_account_id, order_id, position_id, execution_type, symbol, side, volume,
         raw_provider_bid, raw_provider_ask, effective_bid, effective_ask, spread_markup_points,
         slippage_category, slippage_points, base_execution_price, execution_price, required_margin,
         commission, swap, gross_realized_pnl, net_realized_pnl, provider, provider_reference,
         executed_at, created_at
       ) VALUES (
         $1, $2, $3, $4, $5, 'EURUSD', $6, $7, $8, $9, $10, $11, $12, $13,
         $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
       )`,
      [
        input.id ?? EXECUTION_ID,
        input.tradingAccountId === undefined ? ACCOUNT_ID : input.tradingAccountId,
        input.orderId ?? null,
        input.positionId ?? null,
        input.executionType ?? "OPEN",
        input.side ?? "BUY",
        input.volume ?? "1.12345678",
        input.rawProviderBid === undefined ? "1.12340001" : input.rawProviderBid,
        input.rawProviderAsk === undefined ? "1.12350002" : input.rawProviderAsk,
        input.effectiveBid === undefined ? "1.12330003" : input.effectiveBid,
        input.effectiveAsk === undefined ? "1.12360004" : input.effectiveAsk,
        input.spreadMarkupPoints ?? "0.00000005",
        input.slippageCategory === undefined ? "STOP_TRIGGER" : input.slippageCategory,
        input.slippagePoints ?? "-0.00000006",
        input.baseExecutionPrice === undefined ? "1.12345007" : input.baseExecutionPrice,
        input.executionPrice ?? "1.12344008",
        input.requiredMargin === undefined ? null : input.requiredMargin,
        input.commission ?? "-2.12345678",
        input.swap ?? "-1.12345678",
        input.grossRealizedPnl === undefined ? "-10.12345678" : input.grossRealizedPnl,
        input.netRealizedPnl === undefined ? "-13.37037034" : input.netRealizedPnl,
        input.provider === undefined ? "MOCK" : input.provider,
        input.providerReference === undefined ? "provider-reference-1" : input.providerReference,
      ],
    );
  }

  async function checkDefinitions(tableName: string): Promise<Map<string, string>> {
    const result = await testDatabase.client.query<{ conname: string; definition: string }>(
      `SELECT conname, pg_get_constraintdef(oid) AS definition
         FROM pg_constraint
        WHERE conrelid = $1::regclass
          AND contype = 'c'
        ORDER BY conname`,
      [tableName],
    );

    return new Map(result.rows.map((row) => [row.conname, row.definition]));
  }

  function expectExactTextVocabulary(
    checks: ReadonlyMap<string, string>,
    constraintName: string,
    expectedValues: readonly string[],
  ): void {
    const definition = checks.get(constraintName);

    expect(definition, `missing ${constraintName}`).toBeDefined();

    const actualValues = [
      ...new Set(
        [...(definition ?? "").matchAll(/'((?:''|[^'])*)'::text/g)].map((match) =>
          (match[1] ?? "").replaceAll("''", "'"),
        ),
      ),
    ].sort();

    expect(actualValues).toEqual([...expectedValues].sort());
  }

  async function indexDefinitions(tableName: string): Promise<Map<string, string>> {
    const result = await testDatabase.client.query<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef
         FROM pg_indexes
        WHERE schemaname = 'public'
          AND tablename = $1
        ORDER BY indexname`,
      [tableName],
    );

    return new Map(result.rows.map((row) => [row.indexname, row.indexdef]));
  }

  it("preserves exactly the four Day 6 tables through the current migration chain", async () => {
    const migrations = await testDatabase.client.query<{ count: string }>(
      "SELECT COUNT(*) AS count FROM drizzle.__drizzle_migrations",
      [],
    );
    const allTables = await testDatabase.client.query<{ table_name: string }>(
      `SELECT table_name
         FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_type = 'BASE TABLE'
        ORDER BY table_name`,
      [],
    );
    const daySixTables = allTables.rows
      .map((row) => row.table_name)
      .filter((tableName) =>
        ["trading_accounts", "orders", "positions", "trade_executions"].includes(tableName),
      );

    expect(migrations.rows[0]?.count).toBe("69");
    expect(allTables.rows).toHaveLength(180);
    expect(daySixTables).toEqual(["orders", "positions", "trade_executions", "trading_accounts"]);
  });

  it("stores every Day 6 authoritative numeric as numeric(24,8)", async () => {
    const columns = await testDatabase.client.query<{
      table_name: string;
      column_name: string;
      data_type: string;
      numeric_precision: number;
      numeric_scale: number;
    }>(
      `SELECT table_name, column_name, data_type, numeric_precision, numeric_scale
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = ANY($1::text[])
          AND data_type = 'numeric'
        ORDER BY table_name, ordinal_position`,
      [["trading_accounts", "orders", "positions", "trade_executions"]],
    );

    expect(columns.rows.map((column) => `${column.table_name}.${column.column_name}`)).toEqual([
      "orders.requested_volume",
      "orders.requested_price",
      "orders.stop_loss",
      "orders.take_profit",
      "positions.initial_volume",
      "positions.open_volume",
      "positions.entry_price",
      "positions.stop_loss",
      "positions.take_profit",
      "trade_executions.volume",
      "trade_executions.raw_provider_bid",
      "trade_executions.raw_provider_ask",
      "trade_executions.effective_bid",
      "trade_executions.effective_ask",
      "trade_executions.spread_markup_points",
      "trade_executions.slippage_points",
      "trade_executions.base_execution_price",
      "trade_executions.execution_price",
      "trade_executions.commission",
      "trade_executions.swap",
      "trade_executions.gross_realized_pnl",
      "trade_executions.net_realized_pnl",
      "trade_executions.required_margin",
      "trading_accounts.starting_balance",
      "trading_accounts.balance",
      "trading_accounts.equity_snapshot",
      "trading_accounts.floating_pnl_snapshot",
      "trading_accounts.realized_pnl_snapshot",
      "trading_accounts.used_margin_snapshot",
    ]);
    expect(columns.rows.every((column) => column.data_type === "numeric")).toBe(true);
    expect(columns.rows.every((column) => column.numeric_precision === 24)).toBe(true);
    expect(columns.rows.every((column) => column.numeric_scale === 8)).toBe(true);
  });

  it("keeps Day 6 primary keys and required timestamps application supplied", async () => {
    const columns = await testDatabase.client.query<{
      table_name: string;
      column_name: string;
      is_nullable: string;
      column_default: string | null;
    }>(
      `SELECT table_name, column_name, is_nullable, column_default
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND (table_name, column_name) IN (
            ('trading_accounts', 'id'),
            ('trading_accounts', 'created_at'),
            ('trading_accounts', 'updated_at'),
            ('orders', 'id'),
            ('orders', 'created_at'),
            ('positions', 'id'),
            ('positions', 'opened_at'),
            ('trade_executions', 'id'),
            ('trade_executions', 'executed_at'),
            ('trade_executions', 'created_at')
          )
        ORDER BY table_name, ordinal_position`,
      [],
    );

    expect(columns.rows).toHaveLength(10);
    expect(columns.rows.every((column) => column.is_nullable === "NO")).toBe(true);
    expect(columns.rows.every((column) => column.column_default === null)).toBe(true);
  });

  it("creates the six Day 6 foreign keys with exact nullability and NO ACTION rules", async () => {
    const foreignKeys = await testDatabase.client.query<{
      table_name: string;
      column_name: string;
      foreign_table_name: string;
      foreign_column_name: string;
      is_nullable: string;
      delete_rule: string;
      update_rule: string;
    }>(
      `SELECT tc.table_name,
              kcu.column_name,
              ccu.table_name AS foreign_table_name,
              ccu.column_name AS foreign_column_name,
              columns.is_nullable,
              rc.delete_rule,
              rc.update_rule
         FROM information_schema.table_constraints AS tc
         JOIN information_schema.key_column_usage AS kcu
           ON tc.constraint_catalog = kcu.constraint_catalog
          AND tc.constraint_schema = kcu.constraint_schema
          AND tc.constraint_name = kcu.constraint_name
         JOIN information_schema.referential_constraints AS rc
           ON tc.constraint_catalog = rc.constraint_catalog
          AND tc.constraint_schema = rc.constraint_schema
          AND tc.constraint_name = rc.constraint_name
         JOIN information_schema.constraint_column_usage AS ccu
           ON rc.unique_constraint_catalog = ccu.constraint_catalog
          AND rc.unique_constraint_schema = ccu.constraint_schema
          AND rc.unique_constraint_name = ccu.constraint_name
         JOIN information_schema.columns AS columns
           ON columns.table_schema = tc.table_schema
          AND columns.table_name = tc.table_name
          AND columns.column_name = kcu.column_name
        WHERE tc.constraint_type = 'FOREIGN KEY'
          AND tc.table_schema = 'public'
          AND tc.table_name = ANY($1::text[])
        ORDER BY tc.table_name, kcu.column_name`,
      [["trading_accounts", "orders", "positions", "trade_executions"]],
    );

    expect(foreignKeys.rows).toEqual([
      {
        table_name: "orders",
        column_name: "trading_account_id",
        foreign_table_name: "trading_accounts",
        foreign_column_name: "id",
        is_nullable: "NO",
        delete_rule: "NO ACTION",
        update_rule: "NO ACTION",
      },
      {
        table_name: "positions",
        column_name: "trading_account_id",
        foreign_table_name: "trading_accounts",
        foreign_column_name: "id",
        is_nullable: "NO",
        delete_rule: "NO ACTION",
        update_rule: "NO ACTION",
      },
      {
        table_name: "trade_executions",
        column_name: "order_id",
        foreign_table_name: "orders",
        foreign_column_name: "id",
        is_nullable: "YES",
        delete_rule: "NO ACTION",
        update_rule: "NO ACTION",
      },
      {
        table_name: "trade_executions",
        column_name: "position_id",
        foreign_table_name: "positions",
        foreign_column_name: "id",
        is_nullable: "YES",
        delete_rule: "NO ACTION",
        update_rule: "NO ACTION",
      },
      {
        table_name: "trade_executions",
        column_name: "trading_account_id",
        foreign_table_name: "trading_accounts",
        foreign_column_name: "id",
        is_nullable: "NO",
        delete_rule: "NO ACTION",
        update_rule: "NO ACTION",
      },
      {
        table_name: "trading_accounts",
        column_name: "user_id",
        foreign_table_name: "users",
        foreign_column_name: "id",
        is_nullable: "NO",
        delete_rule: "NO ACTION",
        update_rule: "NO ACTION",
      },
    ]);
  });

  it("protects every Day 6 categorical vocabulary as an exact PostgreSQL CHECK set", async () => {
    const tradingAccountChecks = await checkDefinitions("trading_accounts");
    expectExactTextVocabulary(tradingAccountChecks, "trading_accounts_purpose_check", [
      "CHALLENGE",
      "FUNDED",
      "COMPETITION",
    ]);
    expectExactTextVocabulary(tradingAccountChecks, "trading_accounts_currency_check", ["USD"]);
    expectExactTextVocabulary(tradingAccountChecks, "trading_accounts_status_check", [
      "PENDING",
      "ACTIVE",
      "LOCKED",
      "BREACH_PROCESSING",
      "FAILED",
      "CLOSED",
      "ARCHIVED",
    ]);

    const orderChecks = await checkDefinitions("orders");
    expectExactTextVocabulary(orderChecks, "orders_order_type_check", ["MARKET", "LIMIT", "STOP"]);
    expectExactTextVocabulary(orderChecks, "orders_side_check", ["BUY", "SELL"]);
    expectExactTextVocabulary(orderChecks, "orders_status_check", [
      "PENDING",
      "ACCEPTED",
      "TRIGGERED",
      "FILLED",
      "CANCELLED",
      "REJECTED",
      "EXPIRED",
    ]);

    const positionChecks = await checkDefinitions("positions");
    expectExactTextVocabulary(positionChecks, "positions_side_check", ["BUY", "SELL"]);
    expectExactTextVocabulary(positionChecks, "positions_status_check", [
      "OPEN",
      "CLOSING",
      "CLOSED",
    ]);

    const executionChecks = await checkDefinitions("trade_executions");
    expectExactTextVocabulary(executionChecks, "trade_executions_execution_type_check", [
      "OPEN",
      "CLOSE",
      "PARTIAL_CLOSE",
      "SL",
      "TP",
      "LIQUIDATION",
      "PENDING_TRIGGER",
    ]);
    expectExactTextVocabulary(executionChecks, "trade_executions_side_check", ["BUY", "SELL"]);
    expectExactTextVocabulary(executionChecks, "trade_executions_slippage_category_check", [
      "MARKET",
      "STOP_TRIGGER",
      "STOP_LOSS",
      "TAKE_PROFIT",
    ]);
  });

  it("keeps the exact canonical set of optional non-FK Day 6 columns nullable", async () => {
    const columns = await testDatabase.client.query<{ table_name: string; column_name: string }>(
      `SELECT relation.relname AS table_name, attribute.attname AS column_name
         FROM pg_catalog.pg_class AS relation
         JOIN pg_catalog.pg_namespace AS namespace
           ON namespace.oid = relation.relnamespace
         JOIN pg_catalog.pg_attribute AS attribute
           ON attribute.attrelid = relation.oid
        WHERE namespace.nspname = 'public'
          AND relation.relname = ANY($1::text[])
          AND relation.relkind IN ('r', 'p')
          AND attribute.attnum > 0
          AND NOT attribute.attisdropped
          AND NOT attribute.attnotnull
          AND NOT EXISTS (
            SELECT 1
              FROM pg_catalog.pg_constraint AS foreign_key
             WHERE foreign_key.conrelid = relation.oid
               AND foreign_key.contype = 'f'
               AND attribute.attnum = ANY(foreign_key.conkey)
          )
        ORDER BY relation.relname, attribute.attnum`,
      [["trading_accounts", "orders", "positions", "trade_executions"]],
    );

    expect(columns.rows.map((column) => `${column.table_name}.${column.column_name}`)).toEqual([
      "orders.requested_price",
      "orders.stop_loss",
      "orders.take_profit",
      "orders.activated_at",
      "orders.triggered_at",
      "orders.filled_at",
      "orders.cancelled_at",
      "orders.rejected_at",
      "orders.rejection_code",
      "positions.stop_loss",
      "positions.take_profit",
      "positions.closed_at",
      "trade_executions.raw_provider_bid",
      "trade_executions.raw_provider_ask",
      "trade_executions.effective_bid",
      "trade_executions.effective_ask",
      "trade_executions.slippage_category",
      "trade_executions.base_execution_price",
      "trade_executions.gross_realized_pnl",
      "trade_executions.net_realized_pnl",
      "trade_executions.provider",
      "trade_executions.provider_reference",
      "trade_executions.provider_timestamp",
      "trade_executions.execution_config_version",
      "trade_executions.rule_snapshot_version",
      "trade_executions.required_margin",
      "trade_executions.close_reason",
      "trading_accounts.lock_reason",
      "trading_accounts.activated_at",
      "trading_accounts.closed_at",
    ]);
  });

  it("persists exact signed trading-account decimals and applies business defaults", async () => {
    await insertUser();
    await testDatabase.client.query(
      `INSERT INTO trading_accounts (
         id, user_id, public_account_id, purpose, currency, starting_balance, balance,
         equity_snapshot, floating_pnl_snapshot, realized_pnl_snapshot, status, rule_snapshot,
         rule_snapshot_version, created_at, updated_at
       ) VALUES ($1, $2, 'PF-DEFAULTS', 'FUNDED', 'USD', '100000.12345678',
                 '-100.00000001', '-200.00000002', '-300.00000003', '-400.00000004',
                 'ACTIVE', '{}'::jsonb, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [ACCOUNT_ID, USER_ID],
    );

    const account = await testDatabase.client.query<{
      starting_balance: string;
      balance: string;
      equity_snapshot: string;
      floating_pnl_snapshot: string;
      realized_pnl_snapshot: string;
      used_margin_snapshot: string;
      version: string;
    }>(
      `SELECT starting_balance, balance, equity_snapshot, floating_pnl_snapshot,
              realized_pnl_snapshot, used_margin_snapshot, version
         FROM trading_accounts
        WHERE id = $1`,
      [ACCOUNT_ID],
    );

    expect(account.rows[0]).toEqual({
      starting_balance: "100000.12345678",
      balance: "-100.00000001",
      equity_snapshot: "-200.00000002",
      floating_pnl_snapshot: "-300.00000003",
      realized_pnl_snapshot: "-400.00000004",
      used_margin_snapshot: "0.00000000",
      version: "0",
    });
  });

  it("enforces trading-account FK, vocabulary, uniqueness, and numeric checks", async () => {
    await insertUser();
    let sequence = 100;
    const invalid = (input: TradingAccountInput) =>
      insertTradingAccount({
        id: testId(sequence),
        publicAccountId: `PF-INVALID-${sequence++}`,
        ...input,
      });

    await expect(invalid({ userId: null })).rejects.toMatchObject({ code: "23502" });
    await expect(invalid({ userId: testId(999) })).rejects.toMatchObject({ code: "23503" });
    await expect(invalid({ purpose: "DEMO" })).rejects.toMatchObject({ code: "23514" });
    await expect(invalid({ status: "SUSPENDED" })).rejects.toMatchObject({ code: "23514" });
    await expect(invalid({ currency: "EUR" })).rejects.toMatchObject({ code: "23514" });
    await expect(invalid({ startingBalance: "0" })).rejects.toMatchObject({ code: "23514" });
    await expect(invalid({ usedMarginSnapshot: "-0.00000001" })).rejects.toMatchObject({
      code: "23514",
    });
    await expect(invalid({ ruleSnapshotVersion: 0 })).rejects.toMatchObject({ code: "23514" });
    await expect(invalid({ version: "-1" })).rejects.toMatchObject({ code: "23514" });

    await insertTradingAccount();
    await expect(
      insertTradingAccount({ id: testId(sequence), publicAccountId: "PF-TRADING-0001" }),
    ).rejects.toMatchObject({ code: "23505" });

    const checks = await checkDefinitions("trading_accounts");
    expect([...checks.keys()]).toEqual([
      "trading_accounts_balance_history_status_check",
      "trading_accounts_balance_version_check",
      "trading_accounts_currency_check",
      "trading_accounts_purpose_check",
      "trading_accounts_rule_snapshot_version_check",
      "trading_accounts_starting_balance_check",
      "trading_accounts_status_check",
      "trading_accounts_used_margin_snapshot_check",
      "trading_accounts_version_check",
    ]);
    expect(checks.get("trading_accounts_purpose_check")).toContain("'COMPETITION'::text");
    expect(checks.get("trading_accounts_status_check")).toContain("'BREACH_PROCESSING'::text");
  });

  it("creates exactly the canonical trading-account indexes plus PK and public ID uniqueness", async () => {
    const indexes = await indexDefinitions("trading_accounts");

    expect([...indexes.keys()]).toEqual([
      "trading_accounts_pkey",
      "trading_accounts_public_account_id_unique",
      "trading_accounts_purpose_status_idx",
      "trading_accounts_status_updated_at_idx",
      "trading_accounts_user_status_idx",
    ]);
    expect(indexes.get("trading_accounts_public_account_id_unique")).toContain(
      "UNIQUE INDEX trading_accounts_public_account_id_unique",
    );
    expect(indexes.get("trading_accounts_user_status_idx")).toContain("(user_id, status)");
    expect(indexes.get("trading_accounts_purpose_status_idx")).toContain("(purpose, status)");
    expect(indexes.get("trading_accounts_status_updated_at_idx")).toContain("(status, updated_at)");
  });

  it("persists exact order decimals and the version default", async () => {
    await insertUser();
    await insertTradingAccount();
    await testDatabase.client.query(
      `INSERT INTO orders (
         id, trading_account_id, client_command_id, order_type, side, symbol,
         requested_volume, requested_price, stop_loss, take_profit, status, created_at
       ) VALUES ($1, $2, 'market-command', 'MARKET', 'SELL', 'EURUSD',
                 '1.12345678', NULL, '1.10000001', '1.20000002', 'ACCEPTED', CURRENT_TIMESTAMP)`,
      [ORDER_ID, ACCOUNT_ID],
    );
    const order = await testDatabase.client.query<{
      requested_volume: string;
      requested_price: string | null;
      stop_loss: string;
      take_profit: string;
      version: string;
    }>(
      `SELECT requested_volume, requested_price, stop_loss, take_profit, version
         FROM orders
        WHERE id = $1`,
      [ORDER_ID],
    );

    expect(order.rows[0]).toEqual({
      requested_volume: "1.12345678",
      requested_price: null,
      stop_loss: "1.10000001",
      take_profit: "1.20000002",
      version: "0",
    });
  });

  it("enforces the exact order vocabulary, pricing rules, FK, and command uniqueness", async () => {
    await insertUser();
    await insertTradingAccount();
    let sequence = 200;
    const invalid = (input: OrderInput) =>
      insertOrder({
        id: testId(sequence),
        clientCommandId: `invalid-command-${sequence++}`,
        ...input,
      });

    await expect(invalid({ tradingAccountId: null })).rejects.toMatchObject({ code: "23502" });
    await expect(invalid({ tradingAccountId: testId(999) })).rejects.toMatchObject({
      code: "23503",
    });
    await expect(invalid({ side: "SHORT" })).rejects.toMatchObject({ code: "23514" });
    await expect(invalid({ orderType: "TRAILING_STOP" })).rejects.toMatchObject({ code: "23514" });
    await expect(invalid({ status: "PARTIALLY_FILLED" })).rejects.toMatchObject({ code: "23514" });
    await expect(invalid({ requestedVolume: "0" })).rejects.toMatchObject({ code: "23514" });
    await expect(invalid({ orderType: "MARKET", requestedPrice: "1.10" })).rejects.toMatchObject({
      code: "23514",
    });
    await expect(invalid({ orderType: "LIMIT", requestedPrice: null })).rejects.toMatchObject({
      code: "23514",
    });
    await expect(invalid({ orderType: "STOP", requestedPrice: "0" })).rejects.toMatchObject({
      code: "23514",
    });
    await expect(invalid({ stopLoss: "0" })).rejects.toMatchObject({ code: "23514" });
    await expect(invalid({ takeProfit: "-0.00000001" })).rejects.toMatchObject({ code: "23514" });
    await expect(invalid({ version: "-1" })).rejects.toMatchObject({ code: "23514" });

    await insertOrder();
    await expect(
      insertOrder({ id: testId(sequence), clientCommandId: "command-1" }),
    ).rejects.toMatchObject({ code: "23505" });

    const checks = await checkDefinitions("orders");
    expect([...checks.keys()]).toEqual([
      "orders_order_type_check",
      "orders_requested_volume_check",
      "orders_side_check",
      "orders_status_check",
      "orders_stop_loss_check",
      "orders_take_profit_check",
      "orders_type_requested_price_check",
      "orders_version_check",
    ]);
    const statusDefinition = checks.get("orders_status_check");
    expect(statusDefinition).toContain("'TRIGGERED'::text");
    expect(statusDefinition).not.toContain("PARTIALLY_FILLED");
  });

  it("enforces the complete MARKET, LIMIT, and STOP requested-price matrix", async () => {
    await insertUser();
    await insertTradingAccount();

    const cases: readonly {
      orderType: string;
      requestedPrice: string | null;
      accepted: boolean;
    }[] = [
      { orderType: "MARKET", requestedPrice: null, accepted: true },
      { orderType: "MARKET", requestedPrice: "1.12345678", accepted: false },
      { orderType: "LIMIT", requestedPrice: "1.12345678", accepted: true },
      { orderType: "LIMIT", requestedPrice: null, accepted: false },
      { orderType: "LIMIT", requestedPrice: "0", accepted: false },
      { orderType: "STOP", requestedPrice: "1.12345678", accepted: true },
      { orderType: "STOP", requestedPrice: null, accepted: false },
      { orderType: "STOP", requestedPrice: "0", accepted: false },
    ];

    for (const [index, testCase] of cases.entries()) {
      const insert = insertOrder({
        id: testId(220 + index),
        clientCommandId: `price-matrix-${index}`,
        orderType: testCase.orderType,
        requestedPrice: testCase.requestedPrice,
      });

      if (testCase.accepted) {
        await expect(insert).resolves.toBeUndefined();
      } else {
        await expect(insert).rejects.toMatchObject({ code: "23514" });
      }
    }
  });

  it("creates exactly the canonical order indexes plus PK and command uniqueness", async () => {
    const indexes = await indexDefinitions("orders");

    expect([...indexes.keys()]).toEqual([
      "orders_account_client_command_unique",
      "orders_account_status_created_idx",
      "orders_pending_account_created_idx",
      "orders_pending_symbol_price_idx",
      "orders_pkey",
    ]);
    expect(indexes.get("orders_account_status_created_idx")).toContain(
      "(trading_account_id, status, created_at DESC NULLS LAST)",
    );
    expect(indexes.get("orders_pending_account_created_idx")).toContain(
      "(trading_account_id, created_at) WHERE (status = 'PENDING'::text)",
    );
    expect(indexes.get("orders_pending_symbol_price_idx")).toContain(
      "(symbol, requested_price) WHERE (status = 'PENDING'::text)",
    );
  });

  it("persists exact position decimals and permits multiple positions for one account and symbol", async () => {
    await insertUser();
    await insertTradingAccount();
    await insertPosition();
    await insertPosition({ id: testId(301), side: "SELL" });

    const positions = await testDatabase.client.query<{
      initial_volume: string;
      open_volume: string;
      entry_price: string;
      stop_loss: string;
      take_profit: string;
      version: string;
    }>(
      `SELECT initial_volume, open_volume, entry_price, stop_loss, take_profit, version
         FROM positions
        WHERE trading_account_id = $1
          AND symbol = 'EURUSD'
        ORDER BY id`,
      [ACCOUNT_ID],
    );

    expect(positions.rows).toHaveLength(2);
    expect(positions.rows[0]).toEqual({
      initial_volume: "2.12345678",
      open_volume: "1.12345678",
      entry_price: "1.12345678",
      stop_loss: "1.10000001",
      take_profit: "1.20000002",
      version: "0",
    });
  });

  it("enforces position FK, vocabulary, numeric bounds, optional prices, and CLOSED state", async () => {
    await insertUser();
    await insertTradingAccount();
    let sequence = 300;
    const invalid = (input: PositionInput) => insertPosition({ id: testId(sequence++), ...input });

    await expect(invalid({ tradingAccountId: null })).rejects.toMatchObject({ code: "23502" });
    await expect(invalid({ tradingAccountId: testId(999) })).rejects.toMatchObject({
      code: "23503",
    });
    await expect(invalid({ side: "SHORT" })).rejects.toMatchObject({ code: "23514" });
    await expect(invalid({ status: "LIQUIDATED" })).rejects.toMatchObject({ code: "23514" });
    await expect(invalid({ initialVolume: "0" })).rejects.toMatchObject({ code: "23514" });
    await expect(invalid({ openVolume: "-0.00000001" })).rejects.toMatchObject({ code: "23514" });
    await expect(
      invalid({ initialVolume: "1.00000000", openVolume: "1.00000001" }),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(invalid({ entryPrice: "0" })).rejects.toMatchObject({ code: "23514" });
    await expect(invalid({ stopLoss: "0" })).rejects.toMatchObject({ code: "23514" });
    await expect(invalid({ takeProfit: "-0.00000001" })).rejects.toMatchObject({ code: "23514" });
    await expect(
      invalid({ status: "CLOSED", openVolume: "0", closedAt: null }),
    ).rejects.toMatchObject({
      code: "23514",
    });
    await expect(
      invalid({ status: "CLOSED", openVolume: "0.10000000", closedAt: "2026-08-30T00:00:00Z" }),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(invalid({ version: "-1" })).rejects.toMatchObject({ code: "23514" });

    const checks = await checkDefinitions("positions");
    expect([...checks.keys()]).toEqual([
      "positions_closed_state_check",
      "positions_entry_price_check",
      "positions_initial_volume_check",
      "positions_open_volume_nonnegative_check",
      "positions_open_volume_not_above_initial_check",
      "positions_side_check",
      "positions_status_check",
      "positions_stop_loss_check",
      "positions_take_profit_check",
      "positions_version_check",
    ]);
  });

  it("creates exactly the canonical position indexes plus the primary key", async () => {
    const indexes = await indexDefinitions("positions");

    expect([...indexes.keys()]).toEqual([
      "positions_account_status_idx",
      "positions_open_symbol_idx",
      "positions_pkey",
      "positions_symbol_status_idx",
    ]);
    expect(indexes.get("positions_account_status_idx")).toContain("(trading_account_id, status)");
    expect(indexes.get("positions_symbol_status_idx")).toContain("(symbol, status)");
    expect(indexes.get("positions_open_symbol_idx")).toContain(
      "(symbol) WHERE (status = 'OPEN'::text)",
    );
  });

  it("persists exact signed execution decimals, nullable relations, and duplicate provider references", async () => {
    await insertUser();
    await insertTradingAccount();
    await insertExecution();
    await insertExecution({ id: testId(401), requiredMargin: "3333.33333334" });

    const executions = await testDatabase.client.query<{
      order_id: string | null;
      position_id: string | null;
      volume: string;
      raw_provider_bid: string;
      raw_provider_ask: string;
      effective_bid: string;
      effective_ask: string;
      spread_markup_points: string;
      slippage_category: string;
      slippage_points: string;
      base_execution_price: string;
      execution_price: string;
      required_margin: string | null;
      commission: string;
      swap: string;
      gross_realized_pnl: string;
      net_realized_pnl: string;
    }>(
      `SELECT order_id, position_id, volume, raw_provider_bid, raw_provider_ask,
              effective_bid, effective_ask, spread_markup_points, slippage_category,
              slippage_points, base_execution_price, execution_price, required_margin, commission, swap,
              gross_realized_pnl, net_realized_pnl
         FROM trade_executions
        WHERE provider = 'MOCK'
          AND provider_reference = 'provider-reference-1'
        ORDER BY id`,
      [],
    );

    expect(executions.rows).toHaveLength(2);
    expect(executions.rows[0]).toEqual({
      order_id: null,
      position_id: null,
      volume: "1.12345678",
      raw_provider_bid: "1.12340001",
      raw_provider_ask: "1.12350002",
      effective_bid: "1.12330003",
      effective_ask: "1.12360004",
      spread_markup_points: "0.00000005",
      slippage_category: "STOP_TRIGGER",
      slippage_points: "-0.00000006",
      base_execution_price: "1.12345007",
      execution_price: "1.12344008",
      required_margin: null,
      commission: "-2.12345678",
      swap: "-1.12345678",
      gross_realized_pnl: "-10.12345678",
      net_realized_pnl: "-13.37037034",
    });
    expect(executions.rows.map((execution) => execution.required_margin)).toEqual([
      null,
      "3333.33333334",
    ]);
  });

  it("enforces execution relations, exact vocabularies, and positive-only numeric fields", async () => {
    await insertUser();
    await insertTradingAccount();
    await insertOrder();
    await insertPosition();
    await insertExecution({ orderId: ORDER_ID, positionId: POSITION_ID });
    let sequence = 500;
    const invalid = (input: ExecutionInput) =>
      insertExecution({
        id: testId(sequence++),
        providerReference: `invalid-${sequence}`,
        ...input,
      });

    await expect(invalid({ tradingAccountId: null })).rejects.toMatchObject({ code: "23502" });
    await expect(invalid({ tradingAccountId: testId(999) })).rejects.toMatchObject({
      code: "23503",
    });
    await expect(invalid({ orderId: testId(998) })).rejects.toMatchObject({ code: "23503" });
    await expect(invalid({ positionId: testId(997) })).rejects.toMatchObject({ code: "23503" });
    await expect(invalid({ executionType: "ADMIN_CORRECTION" })).rejects.toMatchObject({
      code: "23514",
    });
    await expect(invalid({ side: "SHORT" })).rejects.toMatchObject({ code: "23514" });
    await expect(invalid({ slippageCategory: "STOP" })).rejects.toMatchObject({ code: "23514" });
    await expect(invalid({ volume: "0" })).rejects.toMatchObject({ code: "23514" });
    await expect(invalid({ rawProviderBid: "0" })).rejects.toMatchObject({ code: "23514" });
    await expect(invalid({ rawProviderAsk: "-0.00000001" })).rejects.toMatchObject({
      code: "23514",
    });
    await expect(invalid({ effectiveBid: "0" })).rejects.toMatchObject({ code: "23514" });
    await expect(invalid({ effectiveAsk: "-0.00000001" })).rejects.toMatchObject({ code: "23514" });
    await expect(invalid({ spreadMarkupPoints: "-0.00000001" })).rejects.toMatchObject({
      code: "23514",
    });
    await expect(invalid({ baseExecutionPrice: "0" })).rejects.toMatchObject({ code: "23514" });
    await expect(invalid({ executionPrice: "0" })).rejects.toMatchObject({ code: "23514" });
    await expect(invalid({ requiredMargin: "0" })).rejects.toMatchObject({ code: "23514" });

    const checks = await checkDefinitions("trade_executions");
    expect([...checks.keys()]).toEqual([
      "trade_executions_base_execution_price_check",
      "trade_executions_close_reason_check",
      "trade_executions_effective_ask_check",
      "trade_executions_effective_bid_check",
      "trade_executions_execution_price_check",
      "trade_executions_execution_type_check",
      "trade_executions_raw_provider_ask_check",
      "trade_executions_raw_provider_bid_check",
      "trade_executions_required_margin_check",
      "trade_executions_side_check",
      "trade_executions_slippage_category_check",
      "trade_executions_spread_markup_points_check",
      "trade_executions_volume_check",
    ]);
    const executionTypeDefinition = checks.get("trade_executions_execution_type_check");
    expect(executionTypeDefinition).toContain("'PENDING_TRIGGER'::text");
    expect(executionTypeDefinition).not.toContain("ADMIN_CORRECTION");
    const categoryDefinition = checks.get("trade_executions_slippage_category_check");
    expect(categoryDefinition).toContain("'STOP_TRIGGER'::text");
    expect(categoryDefinition).not.toMatch(/'STOP'::text/);
  });

  it("creates exactly the canonical non-unique execution indexes plus the primary key", async () => {
    const indexes = await indexDefinitions("trade_executions");

    expect([...indexes.keys()]).toEqual([
      "trade_executions_account_executed_idx",
      "trade_executions_order_idx",
      "trade_executions_pkey",
      "trade_executions_position_executed_idx",
      "trade_executions_provider_reference_idx",
      "trade_executions_symbol_executed_idx",
    ]);
    expect(indexes.get("trade_executions_account_executed_idx")).toContain(
      "(trading_account_id, executed_at DESC NULLS LAST)",
    );
    expect(indexes.get("trade_executions_order_idx")).toContain("(order_id)");
    expect(indexes.get("trade_executions_position_executed_idx")).toContain(
      "(position_id, executed_at)",
    );
    expect(indexes.get("trade_executions_symbol_executed_idx")).toContain(
      "(symbol, executed_at DESC NULLS LAST)",
    );
    expect(indexes.get("trade_executions_provider_reference_idx")).toContain(
      "INDEX trade_executions_provider_reference_idx",
    );
    expect(indexes.get("trade_executions_provider_reference_idx")).not.toContain("UNIQUE INDEX");
  });
});
