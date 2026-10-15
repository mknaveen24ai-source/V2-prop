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

const USER_ID = testId(1);
const ADMIN_ID = testId(2);
const CHALLENGE_ID = testId(3);
const TRADING_ACCOUNT_ID = testId(4);
const FUNDED_ACCOUNT_ID = testId(5);
const GENERATION_ID = testId(6);
const CREATED_AT = "2026-08-30T10:00:00.000Z";
const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
const DAY_12_TABLES = [
  "funded_account_instances",
  "funded_accounts",
  "funded_mode_selections",
  "scaling_cycles",
  "scaling_generations",
  "scaling_progress",
  "scaling_reviews",
  "scaling_target_operations",
] as const;

function testId(sequence: number): string {
  return `018f47a4-7f2c-7b10-9f3b-${sequence.toString(16).padStart(12, "0")}`;
}

describe("PostgreSQL Day 12 funded account and scaling persistence", () => {
  let testDatabase: IsolatedTestDatabase;

  beforeAll(async () => {
    const config = loadDatabaseToolingConfig();
    testDatabase = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(config),
      migrationsFolder,
    });
  }, 30_000);

  beforeEach(async () => {
    await insertUser(USER_ID, 120001);
    await insertChallenge(CHALLENGE_ID, USER_ID, 1);
    await insertTradingAccount(TRADING_ACCOUNT_ID, USER_ID, 1);
    await testDatabase.client.query(
      `INSERT INTO admin_identities (
         id, email_normalized, email_original, display_name, role, status, created_at, updated_at
       ) VALUES ($1, 'day12-admin@example.test', 'Day12-Admin@Example.test', 'Day 12 Admin',
                 'SUPER_ADMIN', 'ACTIVE', $2, $2)`,
      [ADMIN_ID, CREATED_AT],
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

  async function insertUser(id: string, displayNumber: number): Promise<void> {
    await testDatabase.client.query(
      `INSERT INTO users (
         id, display_number, email_normalized, email_original, status, created_at, updated_at
       ) VALUES ($1, $2, $3, $3, 'ACTIVE', $4, $4)`,
      [id, displayNumber, `day12-${displayNumber}@example.test`, CREATED_AT],
    );
  }

  async function insertChallenge(id: string, userId: string, sequence: number): Promise<void> {
    const productId = testId(100 + sequence);
    const orderId = testId(200 + sequence);
    await testDatabase.client.query(
      `INSERT INTO challenge_products (
         id, product_version, challenge_type, account_size, base_price, currency, status,
         created_at, updated_at
       ) VALUES ($1, $3, 'ONE_STEP', '10000.00000000', '100.00000000', 'USD', 'ACTIVE',
                 $2, $2)`,
      [productId, CREATED_AT, sequence],
    );
    const checkoutId = await insertChallengeCheckoutFixture(testDatabase, {
      userId,
      challengeProductId: productId,
      productSnapshot: { version: 1 },
      unitBaseAmount: "100.00000000",
      unitFinalAmount: "100.00000000",
      createdAt: CREATED_AT,
    });
    await testDatabase.client.query(
      `INSERT INTO challenge_orders (
         id, public_order_id, checkout_id, user_id, challenge_product_id, product_snapshot, base_amount,
         final_amount, currency, code_application_type, status, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, '{"version":1}'::jsonb, '100.00000000',
                 '100.00000000', 'USD', 'NONE', 'COMPLETED', $6, $6)`,
      [orderId, `PF-D12-${sequence}`, checkoutId, userId, productId, CREATED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO challenges (
         id, user_id, challenge_order_id, challenge_type, original_account_size,
         product_version, current_phase_number, status, created_at
       ) VALUES ($1, $2, $3, 'ONE_STEP', '10000.00000000', $5, 1, 'PASSED', $4)`,
      [id, userId, orderId, CREATED_AT, sequence],
    );
  }

  async function insertTradingAccount(id: string, userId: string, sequence: number): Promise<void> {
    await testDatabase.client.query(
      `INSERT INTO trading_accounts (
         id, user_id, public_account_id, purpose, currency, starting_balance, balance,
         equity_snapshot, floating_pnl_snapshot, realized_pnl_snapshot, status, rule_snapshot,
         rule_snapshot_version, created_at, updated_at
       ) VALUES ($1, $2, $3, 'FUNDED', 'USD', '10000.00000000', '10000.00000000',
                 '10000.00000000', '0.00000000', '0.00000000', 'ACTIVE',
                 '{"version":1}'::jsonb, 1, $4, $4)`,
      [id, userId, `TF-D12-${sequence}`, CREATED_AT],
    );
  }

  async function insertFundedAccount(options?: {
    readonly challengeId?: string;
    readonly id?: string;
    readonly mode?: string | null;
    readonly publicAccountId?: string;
    readonly publicNumber?: number;
    readonly status?: string;
    readonly version?: number;
  }): Promise<void> {
    await testDatabase.client.query(
      `INSERT INTO funded_accounts (
         id, user_id, source_challenge_id, public_account_id, public_number, mode,
         original_funded_size, current_funded_size, status, created_at, updated_at, version
       ) VALUES ($1, $2, $3, $4, $5, $6, '10000.00000000', '10000.00000000', $7, $8, $8,
                 COALESCE($9, 0))`,
      [
        options?.id ?? FUNDED_ACCOUNT_ID,
        USER_ID,
        options?.challengeId ?? CHALLENGE_ID,
        options?.publicAccountId ?? "F0000001",
        options?.publicNumber ?? 1,
        options?.mode === undefined ? null : options.mode,
        options?.status ?? "PENDING_MODE_SELECTION",
        CREATED_AT,
        options?.version ?? null,
      ],
    );
  }

  async function insertGeneration(options?: {
    readonly fundedAccountId?: string;
    readonly generationNumber?: number;
    readonly id?: string;
    readonly scaleLevel?: number;
  }): Promise<void> {
    await testDatabase.client.query(
      `INSERT INTO scaling_generations (
         id, funded_account_id, scale_level, generation_number, baseline, started_at, end_reason
       ) VALUES ($1, $2, $3, $4, '10000.00000000', $5, $6)`,
      [
        options?.id ?? GENERATION_ID,
        options?.fundedAccountId ?? FUNDED_ACCOUNT_ID,
        options?.scaleLevel ?? 0,
        options?.generationNumber ?? 1,
        CREATED_AT,
        null,
      ],
    );
  }

  async function insertCycle(id: string, cycleNumber: number, status = "ANY_OPEN_STATE") {
    return testDatabase.client.query(
      `INSERT INTO scaling_cycles (
         id, scaling_generation_id, cycle_number, baseline, target_profit_amount,
         target_equity, status, created_at
       ) VALUES ($1, $2, $3, '10000.00000000', '200.00000000', '10200.00000000', $4, $5)`,
      [id, GENERATION_ID, cycleNumber, status, CREATED_AT],
    );
  }

  it("preserves exactly eight Day 12 tables through the current migration chain", async () => {
    const tables = await testDatabase.client.query<{ table_name: string }>(
      `SELECT table_name
         FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_name = ANY($1::text[])
        ORDER BY table_name`,
      [[...DAY_12_TABLES]],
    );
    const applicationTables = await testDatabase.client.query<{ count: string }>(
      `SELECT COUNT(*) AS count
         FROM information_schema.tables
        WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
      [],
    );
    const migrations = await testDatabase.client.query<{ count: string }>(
      "SELECT COUNT(*) AS count FROM drizzle.__drizzle_migrations",
      [],
    );
    expect(tables.rows.map((row) => row.table_name)).toEqual(DAY_12_TABLES);
    expect(tables.rows).toHaveLength(8);
    expect(applicationTables.rows[0]?.count).toBe("128");
    expect(migrations.rows[0]?.count).toBe("42");
  });

  it("matches every Day 12 column type, precision, nullability, and default", async () => {
    const columns = await testDatabase.client.query<{
      column_default: string | null;
      column_name: string;
      is_nullable: "NO" | "YES";
      numeric_precision: number | null;
      numeric_scale: number | null;
      table_name: string;
      udt_name: string;
    }>(
      `SELECT table_name, column_name, udt_name, is_nullable, column_default,
              numeric_precision, numeric_scale
         FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = ANY($1::text[])
        ORDER BY table_name, ordinal_position`,
      [[...DAY_12_TABLES]],
    );
    const signatures = columns.rows.map(
      (column) =>
        `${column.table_name}.${column.column_name}:${column.udt_name}:${column.numeric_precision ?? "-"}:${column.numeric_scale ?? "-"}:${column.is_nullable}:${column.column_default ?? "-"}`,
    );

    expect(signatures).toEqual([
      "funded_account_instances.id:uuid:-:-:NO:-",
      "funded_account_instances.funded_account_id:uuid:-:-:NO:-",
      "funded_account_instances.trading_account_id:uuid:-:-:NO:-",
      "funded_account_instances.instance_number:int4:32:0:NO:-",
      "funded_account_instances.status:text:-:-:NO:-",
      "funded_account_instances.started_at:timestamptz:-:-:NO:-",
      "funded_account_instances.ended_at:timestamptz:-:-:YES:-",
      "funded_accounts.id:uuid:-:-:NO:-",
      "funded_accounts.user_id:uuid:-:-:NO:-",
      "funded_accounts.source_challenge_id:uuid:-:-:NO:-",
      "funded_accounts.public_account_id:text:-:-:NO:-",
      "funded_accounts.public_number:int8:64:0:NO:-",
      "funded_accounts.mode:text:-:-:YES:-",
      "funded_accounts.original_funded_size:numeric:24:8:NO:-",
      "funded_accounts.current_funded_size:numeric:24:8:NO:-",
      "funded_accounts.status:text:-:-:NO:-",
      "funded_accounts.activated_at:timestamptz:-:-:YES:-",
      "funded_accounts.failed_at:timestamptz:-:-:YES:-",
      "funded_accounts.created_at:timestamptz:-:-:NO:-",
      "funded_accounts.updated_at:timestamptz:-:-:NO:-",
      "funded_accounts.version:int8:64:0:NO:0",
      "funded_accounts.last_closed_trade_at:timestamptz:-:-:YES:-",
      "funded_accounts.inactivity_deadline_at:timestamptz:-:-:YES:-",
      "funded_mode_selections.funded_account_id:uuid:-:-:NO:-",
      "funded_mode_selections.mode:text:-:-:NO:-",
      "funded_mode_selections.selected_by_user_id:uuid:-:-:NO:-",
      "funded_mode_selections.selected_at:timestamptz:-:-:NO:-",
      "scaling_cycles.id:uuid:-:-:NO:-",
      "scaling_cycles.scaling_generation_id:uuid:-:-:NO:-",
      "scaling_cycles.cycle_number:int4:32:0:NO:-",
      "scaling_cycles.baseline:numeric:24:8:NO:-",
      "scaling_cycles.target_profit_pct:numeric:12:8:NO:'2'::numeric",
      "scaling_cycles.target_profit_amount:numeric:24:8:NO:-",
      "scaling_cycles.target_equity:numeric:24:8:NO:-",
      "scaling_cycles.status:text:-:-:NO:-",
      "scaling_cycles.reached_at:timestamptz:-:-:YES:-",
      "scaling_cycles.settled_at:timestamptz:-:-:YES:-",
      "scaling_cycles.qualifying_gross_amount:numeric:24:8:YES:-",
      "scaling_cycles.created_at:timestamptz:-:-:NO:-",
      "scaling_generations.id:uuid:-:-:NO:-",
      "scaling_generations.funded_account_id:uuid:-:-:NO:-",
      "scaling_generations.scale_level:int2:16:0:NO:-",
      "scaling_generations.generation_number:int4:32:0:NO:-",
      "scaling_generations.baseline:numeric:24:8:NO:-",
      "scaling_generations.started_at:timestamptz:-:-:NO:-",
      "scaling_generations.ended_at:timestamptz:-:-:YES:-",
      "scaling_generations.end_reason:text:-:-:YES:-",
      "scaling_progress.funded_account_id:uuid:-:-:NO:-",
      "scaling_progress.current_scale_level:int2:16:0:NO:-",
      "scaling_progress.current_baseline:numeric:24:8:NO:-",
      "scaling_progress.generation_number:int4:32:0:NO:1",
      "scaling_progress.paid_qualifying_payout_count:int2:16:0:NO:0",
      "scaling_progress.updated_at:timestamptz:-:-:NO:-",
      "scaling_progress.version:int8:64:0:NO:0",
      "scaling_reviews.id:uuid:-:-:NO:-",
      "scaling_reviews.funded_account_id:uuid:-:-:NO:-",
      "scaling_reviews.generation_id:uuid:-:-:NO:-",
      "scaling_reviews.from_level:int2:16:0:NO:-",
      "scaling_reviews.from_size:numeric:24:8:NO:-",
      "scaling_reviews.proposed_level:int2:16:0:NO:-",
      "scaling_reviews.proposed_size:numeric:24:8:NO:-",
      "scaling_reviews.decision:text:-:-:NO:-",
      "scaling_reviews.admin_id:uuid:-:-:NO:-",
      "scaling_reviews.reason:text:-:-:NO:-",
      "scaling_reviews.risk_snapshot:jsonb:-:-:NO:-",
      "scaling_reviews.created_at:timestamptz:-:-:NO:-",
      "scaling_target_operations.id:uuid:-:-:NO:-",
      "scaling_target_operations.funded_account_id:uuid:-:-:NO:-",
      "scaling_target_operations.scaling_cycle_id:uuid:-:-:NO:-",
      "scaling_target_operations.operation_key:text:-:-:NO:-",
      "scaling_target_operations.trigger_equity:numeric:24:8:NO:-",
      "scaling_target_operations.target_equity:numeric:24:8:NO:-",
      "scaling_target_operations.status:text:-:-:NO:-",
      "scaling_target_operations.triggered_at:timestamptz:-:-:NO:-",
      "scaling_target_operations.completed_at:timestamptz:-:-:YES:-",
      "scaling_target_operations.last_error_code:text:-:-:YES:-",
      "scaling_target_operations.created_at:timestamptz:-:-:NO:-",
      "scaling_target_operations.updated_at:timestamptz:-:-:NO:-",
      "scaling_target_operations.version:int8:64:0:NO:0",
    ]);
    expect(columns.rows.some((column) => ["float4", "float8"].includes(column.udt_name))).toBe(
      false,
    );
    expect(
      columns.rows
        .filter(
          (column) =>
            column.udt_name === "uuid" ||
            ["created_at", "updated_at", "started_at", "selected_at", "triggered_at"].includes(
              column.column_name,
            ),
        )
        .every((column) => column.column_default === null),
    ).toBe(true);
    expect(
      columns.rows.some(
        (column) =>
          ["current_baseline", "scaling_level", "target_balance", "qualifying_payout_id"].includes(
            column.column_name,
          ) && column.table_name === "funded_accounts",
      ),
    ).toBe(false);
    expect(
      columns.rows.some(
        (column) => column.table_name === "scaling_progress" && column.column_name === "status",
      ),
    ).toBe(false);
  });

  it("enforces the funded account contract and exact closed vocabularies", async () => {
    const statuses = [
      "PENDING_MODE_SELECTION",
      "PENDING_ACTIVATION",
      "ACTIVE",
      "PAYOUT_LOCKED",
      "SCALING_REVIEW",
      "HELD",
      "FAILED",
      "RESET_PENDING",
      "CLOSED",
    ];
    for (const status of statuses) {
      await insertFundedAccount({ status });
      await testDatabase.client.query("DELETE FROM funded_accounts WHERE id = $1", [
        FUNDED_ACCOUNT_ID,
      ]);
    }
    for (const mode of [null, "NON_SCALING", "SCALING"]) {
      await insertFundedAccount({ mode });
      await testDatabase.client.query("DELETE FROM funded_accounts WHERE id = $1", [
        FUNDED_ACCOUNT_ID,
      ]);
    }
    await expect(insertFundedAccount({ status: "PENDING_KYC" })).rejects.toMatchObject({
      code: "23514",
    });
    await expect(insertFundedAccount({ status: "INVENTED" })).rejects.toMatchObject({
      code: "23514",
    });
    await expect(insertFundedAccount({ mode: "INVENTED" })).rejects.toMatchObject({
      code: "23514",
    });
    await insertFundedAccount();
    await expect(
      testDatabase.client.query("UPDATE funded_accounts SET public_number = 0 WHERE id = $1", [
        FUNDED_ACCOUNT_ID,
      ]),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      testDatabase.client.query(
        "UPDATE funded_accounts SET original_funded_size = 0 WHERE id = $1",
        [FUNDED_ACCOUNT_ID],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      testDatabase.client.query(
        "UPDATE funded_accounts SET current_funded_size = 0 WHERE id = $1",
        [FUNDED_ACCOUNT_ID],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      testDatabase.client.query("UPDATE funded_accounts SET version = -1 WHERE id = $1", [
        FUNDED_ACCOUNT_ID,
      ]),
    ).rejects.toMatchObject({ code: "23514" });

    await insertChallenge(testId(20), USER_ID, 20);
    await expect(
      insertFundedAccount({ id: testId(21), challengeId: testId(20), publicAccountId: "F0000001" }),
    ).rejects.toMatchObject({ code: "23505" });
    await expect(
      insertFundedAccount({
        id: testId(22),
        challengeId: testId(20),
        publicAccountId: "F0000002",
        publicNumber: 1,
      }),
    ).rejects.toMatchObject({ code: "23505" });
    await expect(
      insertFundedAccount({
        id: testId(23),
        challengeId: CHALLENGE_ID,
        publicAccountId: "F0000003",
        publicNumber: 3,
      }),
    ).rejects.toMatchObject({ code: "23505" });
  });

  it("persists one mode decision and explicit open funded instance history", async () => {
    await insertFundedAccount();
    await testDatabase.client.query(
      `INSERT INTO funded_mode_selections (
         funded_account_id, mode, selected_by_user_id, selected_at
       ) VALUES ($1, 'SCALING', $2, $3)`,
      [FUNDED_ACCOUNT_ID, USER_ID, CREATED_AT],
    );
    await expect(
      testDatabase.client.query(
        `INSERT INTO funded_mode_selections (
           funded_account_id, mode, selected_by_user_id, selected_at
         ) VALUES ($1, 'NON_SCALING', $2, $3)`,
        [FUNDED_ACCOUNT_ID, USER_ID, CREATED_AT],
      ),
    ).rejects.toMatchObject({ code: "23505" });
    await expect(
      testDatabase.client.query("UPDATE funded_mode_selections SET mode = 'INVALID'", []),
    ).rejects.toMatchObject({ code: "23514" });

    await testDatabase.client.query(
      `INSERT INTO funded_account_instances (
         id, funded_account_id, trading_account_id, instance_number, status, started_at
       ) VALUES ($1, $2, $3, 1, 'APPLICATION_DEFINED_STATE', $4)`,
      [testId(30), FUNDED_ACCOUNT_ID, TRADING_ACCOUNT_ID, CREATED_AT],
    );
    await expect(
      testDatabase.client.query(
        `INSERT INTO funded_account_instances (
           id, funded_account_id, trading_account_id, instance_number, status, started_at
         ) VALUES ($1, $2, $3, 2, 'ANOTHER_STATE', $4)`,
        [testId(31), FUNDED_ACCOUNT_ID, TRADING_ACCOUNT_ID, CREATED_AT],
      ),
    ).rejects.toMatchObject({ code: "23505" });
    await insertTradingAccount(testId(32), USER_ID, 32);
    await expect(
      testDatabase.client.query(
        `INSERT INTO funded_account_instances (
           id, funded_account_id, trading_account_id, instance_number, status, started_at
         ) VALUES ($1, $2, $3, 1, 'OPEN_TEXT', $4)`,
        [testId(33), FUNDED_ACCOUNT_ID, testId(32), CREATED_AT],
      ),
    ).rejects.toMatchObject({ code: "23505" });
    await expect(
      testDatabase.client.query(
        "UPDATE funded_account_instances SET instance_number = 0 WHERE id = $1",
        [testId(30)],
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("enforces scaling progress and generation structure while leaving end reasons open", async () => {
    await insertFundedAccount({ mode: "SCALING", status: "ACTIVE" });
    await testDatabase.client.query(
      `INSERT INTO scaling_progress (
         funded_account_id, current_scale_level, current_baseline, updated_at
       ) VALUES ($1, 0, '10000.00000000', $2)`,
      [FUNDED_ACCOUNT_ID, CREATED_AT],
    );
    const progress = await testDatabase.client.query<{
      generation_number: number;
      paid_qualifying_payout_count: number;
      version: string;
    }>(
      `SELECT generation_number, paid_qualifying_payout_count, version
         FROM scaling_progress WHERE funded_account_id = $1`,
      [FUNDED_ACCOUNT_ID],
    );
    expect(progress.rows[0]).toEqual({
      generation_number: 1,
      paid_qualifying_payout_count: 0,
      version: "0",
    });
    for (const [column, value] of [
      ["current_scale_level", "6"],
      ["current_scale_level", "-1"],
      ["current_baseline", "0"],
      ["generation_number", "0"],
      ["paid_qualifying_payout_count", "3"],
      ["version", "-1"],
    ]) {
      await expect(
        testDatabase.client.query(
          `UPDATE scaling_progress SET ${column} = $1 WHERE funded_account_id = $2`,
          [value, FUNDED_ACCOUNT_ID],
        ),
      ).rejects.toMatchObject({ code: "23514" });
    }

    await insertGeneration();
    await testDatabase.client.query(
      "UPDATE scaling_generations SET end_reason = 'APPLICATION_DEFINED_REASON' WHERE id = $1",
      [GENERATION_ID],
    );
    await expect(insertGeneration({ id: testId(40), generationNumber: 1 })).rejects.toMatchObject({
      code: "23505",
    });
    for (const [column, value] of [
      ["scale_level", "6"],
      ["generation_number", "0"],
      ["baseline", "0"],
    ]) {
      await expect(
        testDatabase.client.query(`UPDATE scaling_generations SET ${column} = $1 WHERE id = $2`, [
          value,
          GENERATION_ID,
        ]),
      ).rejects.toMatchObject({ code: "23514" });
    }
  });

  it("supports sequential cycle numbers beyond two and enforces positive snapshots", async () => {
    await insertFundedAccount({ mode: "SCALING", status: "ACTIVE" });
    await insertGeneration();
    await insertCycle(testId(50), 1);
    await insertCycle(testId(51), 2, "UNLOCKED_VOCABULARY");
    await insertCycle(testId(52), 3);
    const saved = await testDatabase.client.query<{
      cycle_number: number;
      target_profit_pct: string;
    }>("SELECT cycle_number, target_profit_pct FROM scaling_cycles ORDER BY cycle_number", []);
    expect(saved.rows).toEqual([
      { cycle_number: 1, target_profit_pct: "2.00000000" },
      { cycle_number: 2, target_profit_pct: "2.00000000" },
      { cycle_number: 3, target_profit_pct: "2.00000000" },
    ]);
    await expect(insertCycle(testId(53), 0)).rejects.toMatchObject({ code: "23514" });
    await expect(insertCycle(testId(54), -1)).rejects.toMatchObject({ code: "23514" });
    await expect(insertCycle(testId(55), 1)).rejects.toMatchObject({ code: "23505" });
    for (const column of [
      "baseline",
      "target_profit_pct",
      "target_profit_amount",
      "target_equity",
      "qualifying_gross_amount",
    ]) {
      await expect(
        testDatabase.client.query(`UPDATE scaling_cycles SET ${column} = 0 WHERE id = $1`, [
          testId(50),
        ]),
      ).rejects.toMatchObject({ code: "23514" });
    }
  });

  it("enforces target-operation vocabulary, positivity, and both idempotency keys", async () => {
    await insertFundedAccount({ mode: "SCALING", status: "ACTIVE" });
    await insertGeneration();
    await insertCycle(testId(60), 1);
    await insertCycle(testId(61), 2);
    const statuses = [
      "CLAIMED",
      "CANCELLING_ORDERS",
      "CLOSING_POSITIONS",
      "SETTLING",
      "LOCKED",
      "COMPLETED",
      "FAILED",
    ];
    for (const [offset, status] of statuses.entries()) {
      await testDatabase.client.query(
        `INSERT INTO scaling_target_operations (
           id, funded_account_id, scaling_cycle_id, operation_key, trigger_equity,
           target_equity, status, triggered_at, created_at, updated_at
         ) VALUES ($1, $2, $3, $4, '10201.00000000', '10200.00000000', $5, $6, $6, $6)`,
        [
          testId(70 + offset),
          FUNDED_ACCOUNT_ID,
          testId(60),
          `operation-${offset}`,
          status,
          CREATED_AT,
        ],
      );
      await testDatabase.client.query("DELETE FROM scaling_target_operations", []);
    }
    await testDatabase.client.query(
      `INSERT INTO scaling_target_operations (
         id, funded_account_id, scaling_cycle_id, operation_key, trigger_equity,
         target_equity, status, triggered_at, created_at, updated_at
       ) VALUES ($1, $2, $3, 'operation-fixed', '10201.00000000', '10200.00000000',
                 'CLAIMED', $4, $4, $4)`,
      [testId(80), FUNDED_ACCOUNT_ID, testId(60), CREATED_AT],
    );
    await expect(
      testDatabase.client.query(
        `INSERT INTO scaling_target_operations (
           id, funded_account_id, scaling_cycle_id, operation_key, trigger_equity,
           target_equity, status, triggered_at, created_at, updated_at
         ) VALUES ($1, $2, $3, 'operation-other', '1', '1', 'CLAIMED', $4, $4, $4)`,
        [testId(81), FUNDED_ACCOUNT_ID, testId(60), CREATED_AT],
      ),
    ).rejects.toMatchObject({ code: "23505" });
    await expect(
      testDatabase.client.query(
        `INSERT INTO scaling_target_operations (
           id, funded_account_id, scaling_cycle_id, operation_key, trigger_equity,
           target_equity, status, triggered_at, created_at, updated_at
         ) VALUES ($1, $2, $3, 'operation-fixed', '1', '1', 'CLAIMED', $4, $4, $4)`,
        [testId(82), FUNDED_ACCOUNT_ID, testId(61), CREATED_AT],
      ),
    ).rejects.toMatchObject({ code: "23505" });
    await expect(
      testDatabase.client.query(
        "UPDATE scaling_target_operations SET status = 'UNKNOWN' WHERE id = $1",
        [testId(80)],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    for (const column of ["trigger_equity", "target_equity"]) {
      await expect(
        testDatabase.client.query(
          `UPDATE scaling_target_operations SET ${column} = 0 WHERE id = $1`,
          [testId(80)],
        ),
      ).rejects.toMatchObject({ code: "23514" });
    }
    await expect(
      testDatabase.client.query("UPDATE scaling_target_operations SET version = -1 WHERE id = $1", [
        testId(80),
      ]),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("stores append-oriented HOLD then APPROVE review evidence", async () => {
    await insertFundedAccount({ mode: "SCALING", status: "SCALING_REVIEW" });
    await insertGeneration();
    for (const [offset, decision] of ["HOLD", "APPROVE"].entries()) {
      await testDatabase.client.query(
        `INSERT INTO scaling_reviews (
           id, funded_account_id, generation_id, from_level, from_size, proposed_level,
           proposed_size, decision, admin_id, reason, risk_snapshot, created_at
         ) VALUES ($1, $2, $3, 0, '10000.00000000', 1, '20000.00000000', $4, $5,
                   'review evidence', '{"risk":"snapshot"}'::jsonb, $6)`,
        [testId(90 + offset), FUNDED_ACCOUNT_ID, GENERATION_ID, decision, ADMIN_ID, CREATED_AT],
      );
    }
    const history = await testDatabase.client.query<{ decision: string }>(
      "SELECT decision FROM scaling_reviews ORDER BY id",
      [],
    );
    expect(history.rows.map((row) => row.decision)).toEqual(["HOLD", "APPROVE"]);
    for (const decision of ["REJECT_CONTINUE", "REJECT_BREACH"]) {
      await testDatabase.client.query("UPDATE scaling_reviews SET decision = $1 WHERE id = $2", [
        decision,
        testId(90),
      ]);
    }
    await expect(
      testDatabase.client.query("UPDATE scaling_reviews SET decision = 'UNKNOWN' WHERE id = $1", [
        testId(90),
      ]),
    ).rejects.toMatchObject({ code: "23514" });
    for (const [column, value] of [
      ["from_level", "5"],
      ["proposed_level", "0"],
      ["from_size", "0"],
      ["proposed_size", "0"],
    ]) {
      await expect(
        testDatabase.client.query(`UPDATE scaling_reviews SET ${column} = $1 WHERE id = $2`, [
          value,
          testId(90),
        ]),
      ).rejects.toMatchObject({ code: "23514" });
    }
  });

  it("has exactly the 14 locked NO ACTION foreign keys", async () => {
    const foreignKeys = await testDatabase.client.query<{
      child_column: string;
      child_table: string;
      delete_action: string;
      is_nullable: string;
      parent_column: string;
      parent_table: string;
      update_action: string;
    }>(
      `SELECT child.relname AS child_table,
              child_attribute.attname AS child_column,
              parent.relname AS parent_table,
              parent_attribute.attname AS parent_column,
              columns.is_nullable,
              con.confdeltype::text AS delete_action,
              con.confupdtype::text AS update_action
         FROM pg_constraint AS con
         JOIN pg_class AS child ON child.oid = con.conrelid
         JOIN pg_class AS parent ON parent.oid = con.confrelid
         JOIN LATERAL unnest(con.conkey, con.confkey)
              AS keys(child_number, parent_number) ON true
         JOIN pg_attribute AS child_attribute
           ON child_attribute.attrelid = child.oid AND child_attribute.attnum = keys.child_number
         JOIN pg_attribute AS parent_attribute
           ON parent_attribute.attrelid = parent.oid AND parent_attribute.attnum = keys.parent_number
         JOIN information_schema.columns AS columns
           ON columns.table_schema = 'public'
          AND columns.table_name = child.relname
          AND columns.column_name = child_attribute.attname
        WHERE con.contype = 'f' AND child.relname = ANY($1::text[])
        ORDER BY child.relname, child_attribute.attname`,
      [[...DAY_12_TABLES]],
    );
    expect(
      foreignKeys.rows.map(
        (row) =>
          `${row.child_table}.${row.child_column}->${row.parent_table}.${row.parent_column}:${row.is_nullable}:${row.delete_action}:${row.update_action}`,
      ),
    ).toEqual([
      "funded_account_instances.funded_account_id->funded_accounts.id:NO:a:a",
      "funded_account_instances.trading_account_id->trading_accounts.id:NO:a:a",
      "funded_accounts.source_challenge_id->challenges.id:NO:a:a",
      "funded_accounts.user_id->users.id:NO:a:a",
      "funded_mode_selections.funded_account_id->funded_accounts.id:NO:a:a",
      "funded_mode_selections.selected_by_user_id->users.id:NO:a:a",
      "scaling_cycles.scaling_generation_id->scaling_generations.id:NO:a:a",
      "scaling_generations.funded_account_id->funded_accounts.id:NO:a:a",
      "scaling_progress.funded_account_id->funded_accounts.id:NO:a:a",
      "scaling_reviews.admin_id->admin_identities.id:NO:a:a",
      "scaling_reviews.funded_account_id->funded_accounts.id:NO:a:a",
      "scaling_reviews.generation_id->scaling_generations.id:NO:a:a",
      "scaling_target_operations.funded_account_id->funded_accounts.id:NO:a:a",
      "scaling_target_operations.scaling_cycle_id->scaling_cycles.id:NO:a:a",
    ]);
    expect(foreignKeys.rows).toHaveLength(14);
  });

  it("has exactly the 21 locked physical BTREE indexes without predicates or expressions", async () => {
    const indexes = await testDatabase.client.query<{
      columns: string[];
      index_name: string;
      is_primary: boolean;
      is_unique: boolean;
      method: string;
      predicate: string | null;
      expressions: string | null;
      table_name: string;
    }>(
      `SELECT table_class.relname AS table_name,
              index_class.relname AS index_name,
              index.indisunique AS is_unique,
              index.indisprimary AS is_primary,
              method.amname AS method,
              pg_get_expr(index.indpred, index.indrelid) AS predicate,
              pg_get_expr(index.indexprs, index.indrelid) AS expressions,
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
                 method.amname, index.indpred, index.indexprs, index.indrelid
        ORDER BY table_class.relname, index_class.relname`,
      [[...DAY_12_TABLES]],
    );
    expect(
      indexes.rows.map(
        (row) =>
          `${row.table_name}.${row.is_primary ? "PK" : row.is_unique ? "UNIQUE" : row.index_name}:${row.columns.join(",")}:${row.is_unique}:${row.is_primary}`,
      ),
    ).toEqual([
      "funded_account_instances.UNIQUE:funded_account_id,instance_number:true:false",
      "funded_account_instances.PK:id:true:true",
      "funded_account_instances.UNIQUE:trading_account_id:true:false",
      "funded_accounts.funded_accounts_mode_status_idx:mode,status:false:false",
      "funded_accounts.PK:id:true:true",
      "funded_accounts.UNIQUE:public_account_id:true:false",
      "funded_accounts.UNIQUE:public_number:true:false",
      "funded_accounts.UNIQUE:source_challenge_id:true:false",
      "funded_accounts.funded_accounts_user_status_idx:user_id,status:false:false",
      "funded_mode_selections.PK:funded_account_id:true:true",
      "scaling_cycles.PK:id:true:true",
      "scaling_cycles.UNIQUE:scaling_generation_id,cycle_number:true:false",
      "scaling_generations.UNIQUE:funded_account_id,scale_level,generation_number:true:false",
      "scaling_generations.PK:id:true:true",
      "scaling_progress.PK:funded_account_id:true:true",
      "scaling_reviews.scaling_reviews_funded_created_idx:funded_account_id,created_at DESC:false:false",
      "scaling_reviews.PK:id:true:true",
      "scaling_target_operations.UNIQUE:operation_key:true:false",
      "scaling_target_operations.PK:id:true:true",
      "scaling_target_operations.UNIQUE:scaling_cycle_id:true:false",
      "scaling_target_operations.scaling_target_operations_status_triggered_idx:status,triggered_at:false:false",
    ]);
    expect(indexes.rows).toHaveLength(21);
    expect(
      indexes.rows.every(
        (row) => row.method === "btree" && row.predicate === null && row.expressions === null,
      ),
    ).toBe(true);
  });

  it("reuses existing STATIC drawdown persistence for a FUNDED trading account", async () => {
    await testDatabase.client.query(
      `INSERT INTO drawdown_states (
         trading_account_id, drawdown_type, reference_balance, current_floor, rule_percent,
         updated_at
       ) VALUES ($1, 'STATIC', '10000.00000000', '9800.00000000', '2.00000000', $2)`,
      [TRADING_ACCOUNT_ID, CREATED_AT],
    );
    const state = await testDatabase.client.query<{
      drawdown_type: string;
      reference_balance: string;
      rule_percent: string;
    }>(
      `SELECT drawdown_type, reference_balance, rule_percent
         FROM drawdown_states WHERE trading_account_id = $1`,
      [TRADING_ACCOUNT_ID],
    );
    expect(state.rows[0]).toEqual({
      drawdown_type: "STATIC",
      reference_balance: "10000.00000000",
      rule_percent: "2.00000000",
    });
  });
});
