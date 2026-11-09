import {
  insertChallengeCheckoutFixture,
  plantFundedAccount,
  setDatabaseRiskClock,
} from "@propfirm/database/test-utils";
import type { InstrumentSessionSchedule } from "@propfirm/database";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DrizzleChallengeSettledExecutionMetrics } from "../../challenge-rules/infrastructure/drizzle-settled-execution-metrics.js";
import { AdminBalanceAdjustmentService } from "../application/admin-balance-adjustment-service.js";
import type { EngineRuntime } from "../../runtime/application/index.js";
import type { EngineMarketData } from "../../market-data/application/index.js";
import {
  PostgresPositionClosePersistence,
  type PositionCloseInput,
} from "./postgres-position-close-persistence.js";

type LifecycleReason = "SUBSCRIPTION_EXPIRY" | "EVALUATION_QUALIFICATION" | "ACCOUNT_TERMINATION";
const LIFECYCLE_REASONS: readonly LifecycleReason[] = [
  "SUBSCRIPTION_EXPIRY",
  "EVALUATION_QUALIFICATION",
  "ACCOUNT_TERMINATION",
];

const OPENED_AT = new Date("2026-10-07T10:00:00.000Z");
const EXECUTED_AT = new Date("2026-10-07T12:00:00.000Z");
const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);

describe("position close provenance against PostgreSQL", () => {
  let testDatabase: IsolatedTestDatabase;
  let userId: string;
  let persistence: PostgresPositionClosePersistence;

  beforeAll(async () => {
    testDatabase = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
    persistence = new PostgresPositionClosePersistence(
      testDatabase.client,
      new DrizzleChallengeSettledExecutionMetrics(testDatabase.client, {
        brokerTradingDay: (instant) => instant.toISOString().slice(0, 10),
      }),
    );
  }, 30_000);

  beforeEach(async () => {
    await resetDatabaseTables(testDatabase);
    await setDatabaseRiskClock(testDatabase, EXECUTED_AT);
    userId = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO users
         (id,display_number,email_normalized,email_original,status,created_at,updated_at)
       VALUES ($1,100701,'close-provenance@example.test','close-provenance@example.test',
               'ACTIVE',$2,$2)`,
      [userId, OPENED_AT],
    );
  });

  afterAll(async () => {
    if (testDatabase !== undefined) {
      await testDatabase.close();
      await testDatabase.destroy();
    }
  }, 30_000);

  async function seedPosition(
    overrides: Partial<{
      purpose: "CHALLENGE" | "COMPETITION" | "FUNDED";
      status: "ACTIVE" | "BREACH_PROCESSING";
    }> = {},
  ): Promise<PositionCloseInput> {
    const accountId = randomUUID();
    const positionId = randomUUID();
    // Non-challenge regressions isolate close classification from qualification metrics.
    // Breach cases use the terminal CHALLENGE/BREACH_PROCESSING path.
    await testDatabase.client.query(
      `INSERT INTO trading_accounts
         (id,user_id,public_account_id,purpose,currency,starting_balance,balance,
          equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,
          status,rule_snapshot,rule_snapshot_version,created_at,updated_at,activated_at,version)
       VALUES ($1,$2,$3,$4,'USD',100000,100000,100000,0,0,1000,$5,'{}'::jsonb,7,$6,$6,$6,0)`,
      [
        accountId,
        userId,
        `PF-CLOSE-${accountId}`,
        overrides.purpose ?? "COMPETITION",
        overrides.status ?? "ACTIVE",
        OPENED_AT,
      ],
    );
    await testDatabase.client.query(
      `INSERT INTO positions
         (id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,
          stop_loss,take_profit,opened_at,status,version)
       VALUES ($1,$2,'EURUSD','BUY',1,1,1.1,1.09,1.12,$3,'OPEN',0)`,
      [positionId, accountId, OPENED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO trade_executions
         (id,trading_account_id,position_id,execution_type,symbol,side,volume,
          spread_markup_points,slippage_points,execution_price,commission,swap,
          executed_at,created_at,required_margin)
       VALUES ($1,$2,$3,'OPEN','EURUSD','BUY',1,0,0,1.1,2.5,0,$4,$4,1000)`,
      [randomUUID(), accountId, positionId, OPENED_AT],
    );
    return {
      accountId,
      positionId,
      clientCommandId: `close:${positionId}`,
      executionId: randomUUID(),
      volume: "1",
      grossRealizedPnl: "-2000",
      expectedPositionVersion: 0n,
      expectedOpenVolume: "1",
      rawProviderBid: "1.0801",
      rawProviderAsk: "1.0803",
      effectiveBid: "1.08005",
      effectiveAsk: "1.08035",
      spreadMarkupPoints: "0.0001",
      slippagePoints: "0.00005",
      baseExecutionPrice: "1.08005",
      executionPrice: "1.08",
      closingCommission: "1.25",
      provider: "TEST",
      providerTimestamp: EXECUTED_AT,
      executedAt: EXECUTED_AT,
    };
  }

  async function executionEvidence(executionId: string) {
    const result = await testDatabase.client.query<Record<string, unknown>>(
      `SELECT close_reason,execution_type,symbol,side,volume,raw_provider_bid,raw_provider_ask,
              effective_bid,effective_ask,spread_markup_points,slippage_category,
              slippage_points,base_execution_price,execution_price,required_margin,
              commission,swap,gross_realized_pnl,net_realized_pnl,provider,
              provider_timestamp,executed_at,created_at,execution_config_version,
              rule_snapshot_version,order_id
         FROM trade_executions WHERE id=$1`,
      [executionId],
    );
    expect(result.rows).toHaveLength(1);
    return result.rows[0];
  }

  async function financialState(input: PositionCloseInput) {
    const result = await testDatabase.client.query<Record<string, unknown>>(
      `SELECT account.balance,account.equity_snapshot,account.realized_pnl_snapshot,
              account.version AS account_version,position.entry_price AS fill_price,
              position.initial_volume,position.open_volume,position.status AS position_status,
              position.closed_at,position.version AS position_version
         FROM trading_accounts account
         JOIN positions position ON position.trading_account_id=account.id
        WHERE account.id=$1 AND position.id=$2`,
      [input.accountId, input.positionId],
    );
    expect(result.rows).toHaveLength(1);
    return result.rows[0];
  }

  it.each([
    ["BREACH_LIQUIDATION", "1", "LIQUIDATION"],
    ["MANUAL", "1", "CLOSE"],
    ["MANUAL", "0.4", "PARTIAL_CLOSE"],
    ["STOP_LOSS", "1", "SL"],
    ["TAKE_PROFIT", "1", "TP"],
    ["NEWS_WINDOW", "1", "CLOSE"],
    ["NEWS_WINDOW", "0.4", "PARTIAL_CLOSE"],
    ["COMPETITION_END", "1", "CLOSE"],
    ["COMPETITION_END", "0.4", "PARTIAL_CLOSE"],
  ] as const)("stores %s closing volume %s as %s", async (reason, volume, executionType) => {
    const input = {
      ...(await seedPosition(
        reason === "BREACH_LIQUIDATION"
          ? { purpose: "CHALLENGE", status: "BREACH_PROCESSING" }
          : {},
      )),
      reason,
      volume,
      grossRealizedPnl: volume === "1" ? "-2000" : "-800",
    };
    await persistence.close(input);
    expect(await executionEvidence(input.executionId)).toMatchObject({
      execution_type: executionType,
      close_reason: reason,
      volume: volume === "1" ? "1.00000000" : "0.40000000",
      slippage_category:
        reason === "STOP_LOSS" ? "STOP_LOSS" : reason === "TAKE_PROFIT" ? "TAKE_PROFIT" : null,
    });
    expect(await financialState(input)).toMatchObject({
      position_status: volume === "1" ? "CLOSED" : "OPEN",
      open_volume: volume === "1" ? "0.00000000" : "0.60000000",
    });
    const evidence = await testDatabase.client.query(
      `SELECT mutation.before_balance::text,mutation.delta::text,mutation.after_balance::text,
              mutation.balance_version::text,mutation.source_event_id,
              execution.net_realized_pnl::text
         FROM balance_mutations mutation JOIN trade_executions execution
           ON execution.id=mutation.source_event_id
        WHERE mutation.trading_account_id=$1 AND mutation.source_type='TRADE_SETTLEMENT'`,
      [input.accountId],
    );
    const net = volume === "1" ? "-2003.75000000" : "-802.25000000";
    expect(evidence.rows).toEqual([
      {
        before_balance: "100000.00000000",
        delta: net,
        after_balance: volume === "1" ? "97996.25000000" : "99197.75000000",
        balance_version: "1",
        source_event_id: input.executionId,
        net_realized_pnl: net,
      },
    ]);
  });

  it("journals a profitable close once across identical settlement replay", async () => {
    const input = { ...(await seedPosition()), grossRealizedPnl: "50" };
    await persistence.close(input);
    await persistence.close(input);
    const journal = await testDatabase.client.query(
      "SELECT balance_version::text,before_balance::text,delta::text,after_balance::text FROM balance_mutations WHERE trading_account_id=$1 AND source_event_id=$2",
      [input.accountId, input.executionId],
    );
    expect(journal.rows).toEqual([
      {
        balance_version: "1",
        before_balance: "100000.00000000",
        delta: "46.25000000",
        after_balance: "100046.25000000",
      },
    ]);
  });

  it("does not consume a version on an exactly zero-net close", async () => {
    const input = { ...(await seedPosition()), grossRealizedPnl: "3.75" };
    await persistence.close(input);
    expect(
      (
        await testDatabase.client.query(
          "SELECT balance_version::text,balance::text FROM trading_accounts WHERE id=$1",
          [input.accountId],
        )
      ).rows,
    ).toEqual([{ balance_version: "0", balance: "100000.00000000" }]);
    expect(
      (
        await testDatabase.client.query(
          "SELECT source_type FROM balance_mutations WHERE trading_account_id=$1",
          [input.accountId],
        )
      ).rows,
    ).toEqual([{ source_type: "INITIAL_ACCOUNT" }]);
  });

  it("rejects evaluation admin capital changes without an approved risk-offset policy", async () => {
    const { accountId } = await seedPosition({ purpose: "CHALLENGE" });
    const hot = { balance: "100000.00000000", status: "ACTIVE", positions: [] };
    const runtime = {
      executeAccountCommand: async (
        _id: string,
        action: (account: typeof hot) => Promise<unknown>,
      ) => action(hot),
    } as unknown as EngineRuntime;
    const service = new AdminBalanceAdjustmentService(
      testDatabase.client,
      runtime,
      {} as EngineMarketData,
    );
    await expect(
      service.setBalance({
        accountId,
        adminId: randomUUID(),
        adminSessionId: randomUUID(),
        breakGlassId: randomUUID(),
        governanceRequestId: randomUUID(),
        targetBalance: "100010.12345678",
        expectedBalance: "100000.00000000",
        reason: "Unsupported capital policy proof",
        requestId: "fixture",
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: "ACCOUNT_CAPITAL_POLICY_UNSUPPORTED" });
    expect(
      (
        await testDatabase.client.query(
          `SELECT balance::text,balance_version::text,
         (SELECT count(*)::int FROM balance_adjustments WHERE trading_account_id=$1) AS adjustments
       FROM trading_accounts WHERE id=$1`,
          [accountId],
        )
      ).rows[0],
    ).toEqual({
      balance: "100000.00000000",
      balance_version: "0",
      adjustments: 0,
    });
    // O-02: a refused adjustment leaves no admin audit row either.
    expect(
      (
        await testDatabase.client.query(
          "SELECT count(*)::int AS n FROM admin_audit_events WHERE target_id=$1",
          [accountId],
        )
      ).rows,
    ).toEqual([{ n: 0 }]);
  });

  it("retains CLOSE when a full close omits its manual reason", async () => {
    const input = await seedPosition();
    await persistence.close(input);
    expect(await executionEvidence(input.executionId)).toMatchObject({ execution_type: "CLOSE" });
  });

  it("changes only execution provenance relative to an equivalent generic full close", async () => {
    const manualInput = { ...(await seedPosition()), reason: "MANUAL" as const };
    const manualResult = await persistence.close(manualInput);
    const manualEvidence = await executionEvidence(manualInput.executionId);
    const manualState = await financialState(manualInput);
    const breachInput = {
      ...(await seedPosition({ purpose: "CHALLENGE", status: "BREACH_PROCESSING" })),
      reason: "BREACH_LIQUIDATION" as const,
    };
    const openingBefore = await testDatabase.client.query<Record<string, unknown>>(
      "SELECT * FROM trade_executions WHERE position_id=$1 AND execution_type='OPEN'",
      [breachInput.positionId],
    );
    const breachResult = await persistence.close(breachInput);
    const breachEvidence = await executionEvidence(breachInput.executionId);

    expect(manualEvidence).toMatchObject({ execution_type: "CLOSE" });
    expect(breachEvidence).toEqual({
      ...manualEvidence,
      execution_type: "LIQUIDATION",
      close_reason: "BREACH_LIQUIDATION",
    });
    expect(breachEvidence).toMatchObject({
      base_execution_price: "1.08005000",
      execution_price: "1.08000000",
      gross_realized_pnl: "-2000.00000000",
      net_realized_pnl: "-2003.75000000",
      commission: "1.25000000",
      swap: "0.00000000",
    });
    expect(await financialState(breachInput)).toEqual(manualState);
    expect(manualState).toEqual({
      balance: "97996.25000000",
      equity_snapshot: "97996.25000000",
      realized_pnl_snapshot: "-2003.75000000",
      account_version: "1",
      fill_price: "1.10000000",
      initial_volume: "1.00000000",
      open_volume: "0.00000000",
      position_status: "CLOSED",
      closed_at: EXECUTED_AT,
      position_version: "1",
    });
    expect(breachResult).toEqual({
      ...manualResult,
      executionId: breachInput.executionId,
      positionId: breachInput.positionId,
    });
    const openingAfter = await testDatabase.client.query<Record<string, unknown>>(
      "SELECT * FROM trade_executions WHERE position_id=$1 AND execution_type='OPEN'",
      [breachInput.positionId],
    );
    expect(openingAfter.rows).toEqual(openingBefore.rows);
  });

  it("replays the same breach command without duplicating settlement or changing balance twice", async () => {
    const input = {
      ...(await seedPosition({ purpose: "CHALLENGE", status: "BREACH_PROCESSING" })),
      reason: "BREACH_LIQUIDATION" as const,
    };
    const first = await persistence.close(input);
    const settledState = await financialState(input);
    const settledExecution = await executionEvidence(input.executionId);
    const replayed = await persistence.close(input);
    expect(replayed).toEqual({ ...first, replayed: true });
    expect(
      await persistence.findReplay(
        input.accountId,
        input.clientCommandId,
        input.positionId,
        input.volume,
        input.reason,
      ),
    ).toEqual(replayed);
    expect(await financialState(input)).toEqual(settledState);
    expect(await executionEvidence(input.executionId)).toEqual(settledExecution);

    const durable = await testDatabase.client.query<Record<string, unknown>>(
      `SELECT account.balance,account.version AS account_version,
              (SELECT COUNT(*)::text FROM trade_executions
                WHERE position_id=$2) AS executions,
              (SELECT COUNT(*)::text FROM trade_executions
                WHERE position_id=$2 AND execution_type='LIQUIDATION') AS liquidations,
              (SELECT COUNT(*)::text FROM account_events
                WHERE trading_account_id=$1 AND event_type='PositionSettlementRecorded') AS settlements,
              (SELECT COUNT(*)::text FROM outbox_messages
                WHERE aggregate_id=$3 AND event_type='PositionSettlementRecorded') AS settlement_outbox,
              (SELECT COUNT(*)::text FROM idempotency_records
                WHERE scope='TRADING_POSITION_CLOSE' AND idempotency_key=$4) AS replay_records,
              (SELECT payload->>'executionType' FROM account_events
                WHERE trading_account_id=$1 AND event_type='PositionSettlementRecorded') AS event_execution_type,
              (SELECT payload->>'executionType' FROM outbox_messages
                WHERE aggregate_id=$3 AND event_type='PositionSettlementRecorded') AS outbox_execution_type
         FROM trading_accounts account WHERE account.id=$1`,
      [
        input.accountId,
        input.positionId,
        input.executionId,
        `${input.accountId}:${input.clientCommandId}`,
      ],
    );
    expect(durable.rows[0]).toEqual({
      balance: "97996.25000000",
      account_version: "1",
      executions: "2",
      liquidations: "1",
      settlements: "1",
      settlement_outbox: "1",
      replay_records: "1",
      event_execution_type: "LIQUIDATION",
      outbox_execution_type: "LIQUIDATION",
    });
  });

  it("leaves existing generic CLOSE execution rows unchanged", async () => {
    const historicalInput = { ...(await seedPosition()), reason: "MANUAL" as const };
    await persistence.close(historicalInput);
    const historicalBefore = await testDatabase.client.query<Record<string, unknown>>(
      "SELECT * FROM trade_executions WHERE id=$1",
      [historicalInput.executionId],
    );
    expect(historicalBefore.rows[0]).toMatchObject({ execution_type: "CLOSE" });

    await persistence.close({
      ...(await seedPosition({ purpose: "CHALLENGE", status: "BREACH_PROCESSING" })),
      reason: "BREACH_LIQUIDATION",
    });
    const historicalAfter = await testDatabase.client.query<Record<string, unknown>>(
      "SELECT * FROM trade_executions WHERE id=$1",
      [historicalInput.executionId],
    );
    expect(historicalAfter.rows).toEqual(historicalBefore.rows);
  });

  // PV-ROLLING-MODEL-002 Phase 3 (U3): lifecycle hooks of position close.
  const HOUR = 3_600_000;
  const LIFECYCLE_TABLES = [
    "account_lifecycles",
    "account_lifecycle_accounts",
    "account_lifecycle_holds",
    "account_activity_events",
    "account_liquidation_intents",
  ] as const;

  async function lifecycleTableCounts() {
    const counts: Record<string, string> = {};
    for (const table of LIFECYCLE_TABLES) {
      const result = await testDatabase.client.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM ${table}`,
        [],
      );
      counts[table] = result.rows[0]?.count ?? "?";
    }
    return counts;
  }

  /** A funded account (instance 1) holding one OPEN position, optionally in BREACH_PROCESSING. */
  async function seedFunded(status: "ACTIVE" | "BREACH_PROCESSING" = "ACTIVE") {
    const input = await seedPosition({ purpose: "FUNDED", status });
    const fundedId = await plantFundedAccount(
      testDatabase.client,
      { userId, size: "100000.00000000" },
      OPENED_AT,
    );
    await testDatabase.client.query(
      `INSERT INTO funded_account_instances
         (id,funded_account_id,trading_account_id,instance_number,status,started_at)
       VALUES ($1,$2,$3,1,'ACTIVE',$4)`,
      [randomUUID(), fundedId, input.accountId, OPENED_AT],
    );
    return { input, fundedId };
  }

  /** Maps the funded account to an OPEN FUNDED lifecycle activated `hoursBeforeNow` ago. */
  async function openLifecycle(
    fundedId: string,
    tradingAccountId: string,
    hoursBeforeNow: number,
  ): Promise<string> {
    const lifecycleId = randomUUID();
    const activatedAt = new Date(EXECUTED_AT.getTime() - hoursBeforeNow * HOUR);
    await testDatabase.client.query(
      `INSERT INTO account_lifecycles (id, scope, funded_account_id, state, version)
       VALUES ($1, 'FUNDED', $2, 'PENDING_ACTIVATION', 0)`,
      [lifecycleId, fundedId],
    );
    await testDatabase.client.query(
      `INSERT INTO account_lifecycle_accounts (trading_account_id, lifecycle_id, ordinal)
       VALUES ($1, $2, 1)`,
      [tradingAccountId, lifecycleId],
    );
    await testDatabase.client.query(
      `UPDATE account_lifecycles
          SET state = 'OPEN', activated_at = $2::timestamptz,
              inactivity_deadline_at = $2::timestamptz + interval '240 hours', version = version + 1
        WHERE id = $1`,
      [lifecycleId, activatedAt],
    );
    return lifecycleId;
  }

  async function lifecycleRow(id: string) {
    const result = await testDatabase.client.query<{
      state: string;
      version: string;
      last_qualifying_activity_at: Date | null;
      inactivity_deadline_at: Date | null;
      terminal_reasons: string[] | null;
      terminal_effective_at: Date | null;
    }>(
      `SELECT state, version::text AS version, last_qualifying_activity_at,
              inactivity_deadline_at, terminal_reasons, terminal_effective_at
         FROM account_lifecycles WHERE id = $1`,
      [id],
    );
    return result.rows[0]!;
  }

  async function activityEvents() {
    const result = await testDatabase.client.query<{
      source_type: string;
      source_id: string;
      event_kind: string;
      actor_class: string;
      reason_code: string;
      effective_at: Date;
    }>(
      `SELECT source_type, source_id, event_kind, actor_class, reason_code, effective_at
         FROM account_activity_events ORDER BY effective_at, id`,
      [],
    );
    return result.rows;
  }

  async function fundedOldOwnerState(fundedId: string) {
    const result = await testDatabase.client.query<{
      last_closed_trade_at: Date | null;
      inactivity_deadline_at: Date | null;
    }>("SELECT last_closed_trade_at, inactivity_deadline_at FROM funded_accounts WHERE id = $1", [
      fundedId,
    ]);
    return result.rows[0]!;
  }

  const THIRTY_DAYS = new Date(EXECUTED_AT.getTime() + 30 * 24 * HOUR);

  it("ENG-INERT-close settles an unmapped funded account and no longer writes the retired 30-day columns (Phase 9)", async () => {
    const { input, fundedId } = await seedFunded();
    const oldBefore = await fundedOldOwnerState(fundedId);
    await persistence.close({ ...input, reason: "MANUAL" });
    expect(await financialState(input)).toMatchObject({ position_status: "CLOSED" });
    expect(await fundedOldOwnerState(fundedId)).toEqual(oldBefore);
    expect(oldBefore.inactivity_deadline_at?.getTime()).not.toBe(THIRTY_DAYS.getTime());
    expect(await lifecycleTableCounts()).toEqual({
      account_lifecycles: "0",
      account_lifecycle_accounts: "0",
      account_lifecycle_holds: "0",
      account_activity_events: "0",
      account_liquidation_intents: "0",
    });
  });

  it("ENG-LEG-1 close persistence leaves the funded deadline pair untouched for an unmapped account and holds no 30-day writer", async () => {
    const { input, fundedId } = await seedFunded();
    const before = await fundedOldOwnerState(fundedId);
    await persistence.close({ ...input, reason: "STOP_LOSS" });
    expect(await financialState(input)).toMatchObject({ position_status: "CLOSED" });
    expect(await fundedOldOwnerState(fundedId)).toEqual(before);
    // No production statement may write the retired columns again.
    const source = readFileSync(
      fileURLToPath(new URL("./postgres-position-close-persistence.ts", import.meta.url)),
      "utf8",
    );
    expect(source).not.toMatch(/INTERVAL\s+'30 days'/i);
    expect(source).not.toMatch(/SET[^;`]*inactivity_deadline_at/i);
  });

  it("ENG-LEG-2 close persistence leaves the funded deadline pair untouched for a mapped account while the lifecycle moves", async () => {
    const { input: seeded, fundedId } = await seedFunded();
    const lifecycleId = await openLifecycle(fundedId, seeded.accountId, 48);
    const before = await fundedOldOwnerState(fundedId);
    await persistence.close({ ...seeded, reason: "MANUAL", grossRealizedPnl: "50" });
    expect(await fundedOldOwnerState(fundedId)).toEqual(before);
    expect(await lifecycleRow(lifecycleId)).toMatchObject({
      last_qualifying_activity_at: EXECUTED_AT,
      inactivity_deadline_at: new Date(EXECUTED_AT.getTime() + 240 * HOUR),
    });
  });

  it.each([
    ["MANUAL", "1", "TRADER", "MANUAL"],
    ["MANUAL", "0.4", "TRADER", "MANUAL"],
    ["STOP_LOSS", "1", "TRADER_AUTOMATION", "STOP_LOSS"],
    ["TAKE_PROFIT", "1", "TRADER_AUTOMATION", "TAKE_PROFIT"],
  ] as const)(
    "ENG-CLOSE-activity records one TRADE_CLOSED for %s closing volume %s",
    async (reason, volume, actorClass, reasonCode) => {
      const { input: seeded, fundedId } = await seedFunded();
      const lifecycleId = await openLifecycle(fundedId, seeded.accountId, 48);
      const input = {
        ...seeded,
        reason,
        volume,
        grossRealizedPnl: volume === "1" ? "50" : "20",
      };
      const oldBefore = await fundedOldOwnerState(fundedId);
      await persistence.close(input);
      await persistence.close(input); // identical replay returns before any lifecycle work
      expect(await activityEvents()).toEqual([
        {
          source_type: "TRADE_EXECUTION",
          source_id: input.executionId,
          event_kind: "TRADE_CLOSED",
          actor_class: actorClass,
          reason_code: reasonCode,
          effective_at: EXECUTED_AT,
        },
      ]);
      expect(await lifecycleRow(lifecycleId)).toMatchObject({
        state: "OPEN",
        version: "2",
        last_qualifying_activity_at: EXECUTED_AT,
        inactivity_deadline_at: new Date(EXECUTED_AT.getTime() + 240 * HOUR),
      });
      // EF-LEG-4 (OI-10): the lifecycle is the only inactivity authority (the legacy 30-day writer
      // is retired in Phase 9), so the old columns never move.
      expect(await fundedOldOwnerState(fundedId)).toEqual(oldBefore);
      expect(oldBefore.inactivity_deadline_at?.getTime()).not.toBe(THIRTY_DAYS.getTime());
    },
  );

  it.each([
    ["COMPETITION_END", "ACTIVE"],
    ["BREACH_LIQUIDATION", "BREACH_PROCESSING"],
  ] as const)(
    "ENG-CLOSE-system %s records no activity and leaves the deadline",
    async (reason, status) => {
      const { input: seeded, fundedId } = await seedFunded(status);
      const lifecycleId = await openLifecycle(fundedId, seeded.accountId, 48);
      const before = await lifecycleRow(lifecycleId);
      await persistence.close({ ...seeded, reason });
      expect(await financialState(seeded)).toMatchObject({ position_status: "CLOSED" });
      expect(await activityEvents()).toEqual([]);
      expect(await lifecycleRow(lifecycleId)).toEqual(before);
    },
  );

  it("ENG-CLOSE-terminal persists the settlement at the deadline, records no activity and terminalizes", async () => {
    const { input: seeded, fundedId } = await seedFunded();
    const lifecycleId = await openLifecycle(fundedId, seeded.accountId, 240);
    const input = { ...seeded, reason: "MANUAL" as const, grossRealizedPnl: "50" };
    await persistence.close(input);
    expect(await financialState(input)).toMatchObject({
      position_status: "CLOSED",
      open_volume: "0.00000000",
    });
    expect((await executionEvidence(input.executionId))?.["close_reason"]).toBe("MANUAL");
    const journal = await testDatabase.client.query(
      "SELECT 1 FROM balance_mutations WHERE trading_account_id=$1 AND source_event_id=$2",
      [input.accountId, input.executionId],
    );
    expect(journal.rows).toHaveLength(1);
    expect(await activityEvents()).toEqual([]);
    expect(await lifecycleRow(lifecycleId)).toMatchObject({
      state: "PERMANENTLY_CLOSED",
      terminal_reasons: ["INACTIVITY"],
      terminal_effective_at: EXECUTED_AT,
    });
  });
});

// PV-ROLLING-MODEL-002 Phase 4 (U2): settlement fence, session check and lifecycle reasons.
describe("lifecycle liquidation close against PostgreSQL (P4D 4.7, 5.1)", () => {
  const MINUTE = 60_000;
  const LEASE_UNTIL = new Date(EXECUTED_AT.getTime() + 5 * MINUTE);
  let db: IsolatedTestDatabase;
  let userId: string;
  let persistence: PostgresPositionClosePersistence;
  let serial = 0;

  beforeAll(async () => {
    db = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
    persistence = new PostgresPositionClosePersistence(
      db.client,
      new DrizzleChallengeSettledExecutionMetrics(db.client, {
        brokerTradingDay: (instant) => instant.toISOString().slice(0, 10),
      }),
    );
  }, 30_000);

  beforeEach(async () => {
    await resetDatabaseTables(db);
    await db.client.query("TRUNCATE instrument_session_schedules CASCADE", []);
    await setDatabaseRiskClock(db, EXECUTED_AT);
    userId = randomUUID();
    await db.client.query(
      `INSERT INTO users
         (id,display_number,email_normalized,email_original,status,created_at,updated_at)
       VALUES ($1,100702,'close-lifecycle@example.test','close-lifecycle@example.test',
               'ACTIVE',$2,$2)`,
      [userId, OPENED_AT],
    );
    await session({});
  });

  afterAll(async () => {
    if (db !== undefined) {
      await db.close();
      await db.destroy();
    }
  }, 30_000);

  /** Wednesday 2026-10-07: open from Monday 00:00 to Friday 20:00 unless overridden. */
  async function session(overrides: Partial<InstrumentSessionSchedule> | null) {
    if (overrides === null) return;
    const document: InstrumentSessionSchedule = {
      symbol: "EURUSD",
      timeZone: "UTC",
      authority: "ISOLATED TEST",
      reference: "Lifecycle close fixture",
      approvedBy: "TEST",
      verifiedAt: "2026-10-05T00:00:00Z",
      validFrom: "2026-10-05T00:00:00Z",
      validUntil: "2026-10-12T00:00:00Z",
      suspended: false,
      sessions: [
        { opensAt: "2026-10-05T00:00:00Z", closesAt: "2026-10-09T20:00:00Z", fridayClose: true },
      ],
      ...overrides,
    };
    await db.client.query(
      "INSERT INTO instrument_session_schedules(id,symbol,document,verified_at) VALUES($1,'EURUSD',$2::jsonb,$3)",
      [randomUUID(), JSON.stringify(document), document.verifiedAt],
    );
  }

  interface Seeded {
    readonly accountId: string;
    readonly positionId: string;
    readonly lifecycleId: string;
    readonly purpose: "FUNDED" | "CHALLENGE";
  }

  async function insertPosition(accountId: string, version = 0): Promise<string> {
    const positionId = randomUUID();
    await db.client.query(
      `INSERT INTO positions
         (id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,
          stop_loss,take_profit,opened_at,status,version)
       VALUES ($1,$2,'EURUSD','BUY',1,1,1.1,1.09,1.12,$3,'OPEN',$4)`,
      [positionId, accountId, OPENED_AT, version],
    );
    await db.client.query(
      `INSERT INTO trade_executions
         (id,trading_account_id,position_id,execution_type,symbol,side,volume,
          spread_markup_points,slippage_points,execution_price,commission,swap,
          executed_at,created_at,required_margin)
       VALUES ($1,$2,$3,'OPEN','EURUSD','BUY',1,0,0,1.1,2.5,0,$4,$4,1000)`,
      [randomUUID(), accountId, positionId, OPENED_AT],
    );
    return positionId;
  }

  async function insertAccount(
    purpose: "FUNDED" | "CHALLENGE",
    status: "ACTIVE" | "LOCKED",
    ruleSnapshot = "{}",
  ): Promise<string> {
    const accountId = randomUUID();
    await db.client.query(
      `INSERT INTO trading_accounts
         (id,user_id,public_account_id,purpose,currency,starting_balance,balance,
          equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,
          status,rule_snapshot,rule_snapshot_version,created_at,updated_at,activated_at,version)
       VALUES ($1,$2,$3,$4,'USD',100000,100000,100000,0,0,1000,$5,$6::jsonb,7,$7,$7,$7,0)`,
      [
        accountId,
        userId,
        `PF-LC-${(serial += 1)}-${accountId}`,
        purpose,
        status,
        ruleSnapshot,
        OPENED_AT,
      ],
    );
    return accountId;
  }

  /** FUNDED account with an OPEN FUNDED lifecycle mapped, one OPEN position. */
  async function seedFundedAccount(
    status: "ACTIVE" | "LOCKED" = "ACTIVE",
  ): Promise<Seeded & { fundedId: string }> {
    const accountId = await insertAccount("FUNDED", status);
    const fundedId = await plantFundedAccount(
      db.client,
      { userId, size: "100000.00000000" },
      OPENED_AT,
    );
    await db.client.query(
      `INSERT INTO funded_account_instances
         (id,funded_account_id,trading_account_id,instance_number,status,started_at)
       VALUES ($1,$2,$3,1,'ACTIVE',$4)`,
      [randomUUID(), fundedId, accountId, OPENED_AT],
    );
    const lifecycleId = randomUUID();
    await db.client.query(
      `INSERT INTO account_lifecycles (id, scope, funded_account_id, state, version)
       VALUES ($1, 'FUNDED', $2, 'PENDING_ACTIVATION', 0)`,
      [lifecycleId, fundedId],
    );
    await db.client.query(
      "INSERT INTO account_lifecycle_accounts (trading_account_id, lifecycle_id, ordinal) VALUES ($1, $2, 1)",
      [accountId, lifecycleId],
    );
    await openLifecycle(lifecycleId);
    return {
      accountId,
      positionId: await insertPosition(accountId),
      lifecycleId,
      purpose: "FUNDED",
      fundedId,
    };
  }

  async function openLifecycle(lifecycleId: string) {
    await db.client.query(
      `UPDATE account_lifecycles
          SET state='OPEN', activated_at=$2::timestamptz,
              inactivity_deadline_at=$2::timestamptz + interval '240 hours', version=version+1
        WHERE id=$1`,
      [lifecycleId, new Date(EXECUTED_AT.getTime() - 48 * 3_600_000)],
    );
  }

  /** CHALLENGE account (One-Step style) with an OPEN EVALUATION lifecycle and one OPEN position. */
  async function seedChallengeAccount(
    status: "ACTIVE" | "LOCKED" = "ACTIVE",
    floors: { daily: string; trailing: string } = { daily: "90000", trailing: "90000" },
  ): Promise<Seeded> {
    const label = `${(serial += 1)}`;
    const productId = randomUUID();
    const orderId = randomUUID();
    const challengeId = randomUUID();
    const phaseId = randomUUID();
    const attemptId = randomUUID();
    const snapshot = {
      dailyLossPercent: "2",
      maxDrawdownPercent: "4",
      dailyReferenceMode: "EOD_CLOSED_BALANCE",
      businessModel: "ONE_STEP_2026_10",
    };
    await db.client.query(
      `INSERT INTO challenge_products
         (id,product_version,challenge_type,account_size,base_price,currency,status,created_at,updated_at)
       VALUES ($1,1,'ONE_STEP','100000','100','USD','ACTIVE',$2,$2)`,
      [productId, OPENED_AT],
    );
    const checkoutId = await insertChallengeCheckoutFixture(db, {
      userId,
      challengeProductId: productId,
      productSnapshot: snapshot,
      unitBaseAmount: "100.00000000",
      unitFinalAmount: "100.00000000",
      createdAt: OPENED_AT,
    });
    await db.client.query(
      `INSERT INTO challenge_orders
         (id,public_order_id,checkout_id,user_id,challenge_product_id,product_snapshot,base_amount,
          final_amount,currency,code_application_type,status,created_at,updated_at,completed_at)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,'100','100','USD','NONE','COMPLETED',$7,$7,$7)`,
      [
        orderId,
        `PF-LC-${label}`,
        checkoutId,
        userId,
        productId,
        JSON.stringify(snapshot),
        OPENED_AT,
      ],
    );
    await db.client.query(
      `INSERT INTO challenges
         (id,user_id,challenge_order_id,challenge_type,original_account_size,product_version,
          current_phase_number,status,created_at,version)
       VALUES ($1,$2,$3,'ONE_STEP','100000',1,1,'ACTIVE',$4,1)`,
      [challengeId, userId, orderId, OPENED_AT],
    );
    await db.client.query(
      `INSERT INTO challenge_phases
         (id,challenge_id,phase_number,rule_snapshot,profit_target_pct,status,created_at)
       VALUES ($1,$2,1,$3::jsonb,'12','ACTIVE',$4)`,
      [phaseId, challengeId, JSON.stringify(snapshot), OPENED_AT],
    );
    const accountId = await insertAccount("CHALLENGE", status, JSON.stringify(snapshot));
    await db.client.query(
      `INSERT INTO challenge_phase_attempts
         (id,challenge_phase_id,attempt_number,trading_account_id,public_account_id,
          base_public_number,started_at,deadline_at,status,created_at,version)
       VALUES ($1,$2,1,$3,$4,${162100 + serial},$5,NULL,'ACTIVE',$5,1)`,
      [attemptId, phaseId, accountId, `LC-${label}`, OPENED_AT],
    );
    await db.client.query(
      `INSERT INTO challenge_profit_aggregates
         (challenge_phase_attempt_id,total_net_profit,highest_profitable_day,consistency_pct,updated_at,version)
       VALUES ($1,0,0,NULL,$2,0)`,
      [attemptId, OPENED_AT],
    );
    await db.client.query(
      `INSERT INTO challenge_scalping_aggregates
         (challenge_phase_attempt_id,scalping_realized_net_profit,total_net_profit,scalping_pct,
          completion_hold,updated_at,version)
       VALUES ($1,0,0,NULL,false,$2,0)`,
      [attemptId, OPENED_AT],
    );
    await db.client.query(
      `INSERT INTO daily_risk_states
         (id,trading_account_id,broker_trading_day,reference_balance,reference_equity,
          daily_reference,daily_floor,reference_source,captured_at,rule_snapshot_version)
       VALUES ($1,$2,'2026-10-07',100000,100000,100000,$3,'STARTING_BALANCE',$4,7)`,
      [randomUUID(), accountId, floors.daily, OPENED_AT],
    );
    await db.client.query(
      `INSERT INTO drawdown_states
         (trading_account_id,drawdown_type,highest_balance,reference_balance,current_floor,
          rule_percent,updated_at,version)
       VALUES ($1,'TRAILING_BALANCE',100000,NULL,$2,4,$3,0)`,
      [accountId, floors.trailing, OPENED_AT],
    );
    const lifecycleId = randomUUID();
    await db.client.query(
      `INSERT INTO account_lifecycles (id, scope, challenge_id, state, version)
       VALUES ($1, 'EVALUATION', $2, 'PENDING_ACTIVATION', 0)`,
      [lifecycleId, challengeId],
    );
    await db.client.query(
      "INSERT INTO account_lifecycle_accounts (trading_account_id, lifecycle_id, ordinal) VALUES ($1, $2, 1)",
      [accountId, lifecycleId],
    );
    await openLifecycle(lifecycleId);
    return {
      accountId,
      positionId: await insertPosition(accountId),
      lifecycleId,
      purpose: "CHALLENGE",
    };
  }

  interface Duty {
    readonly intentId: string;
    readonly attemptId: string;
    readonly leaseToken: string;
    readonly commandId: string;
  }

  /** A leased CLOSING intent with one PENDING attempt, written through the real guards. */
  async function seedDuty(
    seeded: Seeded,
    cause: LifecycleReason,
    options: { state?: "CLOSING" | "WAITING_EXECUTABLE_MARKET" } = {},
  ): Promise<Duty> {
    if (cause === "ACCOUNT_TERMINATION") {
      await db.client.query(
        `UPDATE account_lifecycles SET state='PERMANENTLY_CLOSED', terminal_effective_at=$2,
                terminal_recorded_at=$3, terminal_reasons=ARRAY['RISK_BREACH']::text[],
                version=version+1 WHERE id=$1`,
        [seeded.lifecycleId, new Date(EXECUTED_AT.getTime() - 3_600_000), EXECUTED_AT],
      );
    }
    const intentId = randomUUID();
    const attemptId = randomUUID();
    const leaseToken = randomUUID();
    await db.client.query(
      `INSERT INTO account_liquidation_intents
         (id,lifecycle_id,trading_account_id,cause,source_generation_key,required_at,available_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [
        intentId,
        seeded.lifecycleId,
        seeded.accountId,
        cause,
        `gen-${intentId}`,
        new Date(EXECUTED_AT.getTime() - MINUTE),
        EXECUTED_AT,
      ],
    );
    await db.client.query(
      `UPDATE account_liquidation_intents SET state='CANCELLING', lease_owner='worker-u2',
              lease_token=$2, lease_until=$3, version=version+1 WHERE id=$1`,
      [intentId, leaseToken, LEASE_UNTIL],
    );
    await db.client.query(
      "UPDATE account_liquidation_intents SET state='CLOSING', version=version+1 WHERE id=$1",
      [intentId],
    );
    const commandId = `lifecycle-liquidation:${intentId}:${seeded.positionId}:0`;
    await db.client.query(
      `INSERT INTO account_liquidation_attempts
         (id,intent_id,position_id,position_version,requested_volume,close_command_id)
       VALUES ($1,$2,$3,0,1,$4)`,
      [attemptId, intentId, seeded.positionId, commandId],
    );
    if (options.state === "WAITING_EXECUTABLE_MARKET") {
      await db.client.query(
        `UPDATE account_liquidation_intents SET state='WAITING_EXECUTABLE_MARKET',
                lease_owner=NULL, lease_token=NULL, lease_until=NULL, version=version+1 WHERE id=$1`,
        [intentId],
      );
    }
    return { intentId, attemptId, leaseToken, commandId };
  }

  function closeInput(
    seeded: Seeded,
    duty: Duty,
    reason: LifecycleReason,
    overrides: Partial<PositionCloseInput> = {},
  ): PositionCloseInput {
    return {
      accountId: seeded.accountId,
      positionId: seeded.positionId,
      clientCommandId: duty.commandId,
      executionId: randomUUID(),
      volume: "1",
      grossRealizedPnl: "-2000",
      expectedPositionVersion: 0n,
      expectedOpenVolume: "1",
      rawProviderBid: "1.0801",
      rawProviderAsk: "1.0803",
      effectiveBid: "1.08005",
      effectiveAsk: "1.08035",
      spreadMarkupPoints: "0.0001",
      slippagePoints: "0.00005",
      baseExecutionPrice: "1.08005",
      executionPrice: "1.08",
      closingCommission: "1.25",
      provider: "TEST",
      providerTimestamp: EXECUTED_AT,
      executedAt: EXECUTED_AT,
      reason,
      lifecycleFence: {
        intentId: duty.intentId,
        leaseToken: duty.leaseToken,
        attemptId: duty.attemptId,
      },
      ...overrides,
    };
  }

  async function writes(accountId: string) {
    const one = async (sql: string) =>
      (await db.client.query<{ n: string }>(sql, [accountId])).rows[0]!.n;
    return {
      executions: await one(
        "SELECT COUNT(*)::text AS n FROM trade_executions WHERE trading_account_id=$1 AND execution_type<>'OPEN'",
      ),
      idempotency: await one(
        "SELECT COUNT(*)::text AS n FROM idempotency_records WHERE idempotency_key LIKE $1||':%'",
      ),
      events: await one(
        "SELECT COUNT(*)::text AS n FROM account_events WHERE trading_account_id=$1",
      ),
      account: (
        await db.client.query<Record<string, unknown>>(
          "SELECT balance::text,version::text,realized_pnl_snapshot::text,equity_snapshot::text FROM trading_accounts WHERE id=$1",
          [accountId],
        )
      ).rows[0],
      position: (
        await db.client.query<Record<string, unknown>>(
          "SELECT status,open_volume::text,version::text FROM positions WHERE trading_account_id=$1 ORDER BY id",
          [accountId],
        )
      ).rows,
      attempts: (
        await db.client.query<Record<string, unknown>>(
          "SELECT a.outcome,a.trade_execution_id FROM account_liquidation_attempts a JOIN account_liquidation_intents i ON i.id=a.intent_id WHERE i.trading_account_id=$1 ORDER BY a.id",
          [accountId],
        )
      ).rows,
    };
  }

  async function link(duty: Duty, executionId: string) {
    return (
      await db.client.query<{ outcome: string }>(
        `UPDATE account_liquidation_attempts a
            SET outcome = CASE WHEN e.volume = a.requested_volume THEN 'SETTLED' ELSE 'PARTIALLY_SETTLED' END,
                trade_execution_id = e.id, executed_volume = e.volume, evidence = $3::jsonb
           FROM trade_executions e
          WHERE a.id = $1 AND a.outcome = 'PENDING' AND e.id = $2 AND e.provider_reference = a.close_command_id
          RETURNING a.outcome`,
        [duty.attemptId, executionId, JSON.stringify({ executionId })],
      )
    ).rows;
  }

  describe("CP-1 settlement fence matrix", () => {
    const matrix: readonly [
      string,
      (seeded: Seeded, duty: Duty, reason: LifecycleReason) => Promise<Partial<PositionCloseInput>>,
    ][] = [
      [
        "no attempt row",
        () => Promise.resolve({ clientCommandId: "lifecycle-liquidation:none:none:0" }),
      ],
      [
        "wrong lease token",
        (_s, d) =>
          Promise.resolve({
            lifecycleFence: {
              intentId: d.intentId,
              leaseToken: randomUUID(),
              attemptId: d.attemptId,
            },
          }),
      ],
      [
        "wrong attempt id",
        (_s, d) =>
          Promise.resolve({
            lifecycleFence: {
              intentId: d.intentId,
              leaseToken: d.leaseToken,
              attemptId: randomUUID(),
            },
          }),
      ],
      [
        "wrong intent id",
        (_s, d) =>
          Promise.resolve({
            lifecycleFence: {
              intentId: randomUUID(),
              leaseToken: d.leaseToken,
              attemptId: d.attemptId,
            },
          }),
      ],
      [
        "expired lease",
        async () => {
          await setDatabaseRiskClock(db, new Date(LEASE_UNTIL.getTime() + MINUTE));
          return {};
        },
      ],
      [
        "intent WAITING_EXECUTABLE_MARKET",
        async (s, d) => {
          await db.client.query(
            `UPDATE account_liquidation_intents SET state='WAITING_EXECUTABLE_MARKET',
                    lease_owner=NULL, lease_token=NULL, lease_until=NULL, version=version+1 WHERE id=$1`,
            [d.intentId],
          );
          void s;
          return {};
        },
      ],
      [
        "intent RECONCILED",
        async (s, d) => {
          // A PENDING attempt or open exposure forbids RECONCILED (G5), so the attempt is first
          // resolved and the position settled by another actor.
          await db.client.query(
            `UPDATE account_liquidation_attempts SET outcome='FAILED', error_code='POSITION_SUPERSEDED',
                    evidence='{}'::jsonb WHERE id=$1`,
            [d.attemptId],
          );
          await db.client.query(
            "UPDATE positions SET status='CLOSED', open_volume=0, closed_at=$2, version=version+1 WHERE id=$1",
            [s.positionId, EXECUTED_AT],
          );
          await db.client.query(
            `UPDATE account_liquidation_intents i SET state='RECONCILED', version=i.version+1,
                    lease_owner=NULL, lease_token=NULL, lease_until=NULL, completion_proof=p.p,
                    completion_proof_sha256=encode(sha256(convert_to(p.p::text,'UTF8')),'hex')
               FROM (SELECT '{"flat":true}'::jsonb AS p) p WHERE i.id=$1`,
            [d.intentId],
          );
          return {};
        },
      ],
      [
        "attempt already FAILED",
        async (_s, d) => {
          await db.client.query(
            `UPDATE account_liquidation_attempts SET outcome='FAILED', error_code='POSITION_SUPERSEDED',
                    evidence='{}'::jsonb WHERE id=$1`,
            [d.attemptId],
          );
          return {};
        },
      ],
      [
        "cause differs from reason",
        (_s, _d, reason) =>
          Promise.resolve({
            reason:
              reason === "SUBSCRIPTION_EXPIRY" ? "EVALUATION_QUALIFICATION" : "SUBSCRIPTION_EXPIRY",
          }),
      ],
      ["volume differs", () => Promise.resolve({ volume: "0.5" })],
      ["position version differs", () => Promise.resolve({ expectedPositionVersion: 1n })],
      ["another position", async (s) => ({ positionId: await insertPosition(s.accountId) })],
    ];

    it.each(matrix)(
      "%s throws LIFECYCLE_AUTHORITY_LOST and writes nothing",
      async (_name, mutate) => {
        const seeded = await seedFundedAccount();
        // SUBSCRIPTION_EXPIRY keeps the lifecycle OPEN so every fixture reaches CLOSING.
        const duty = await seedDuty(seeded, "SUBSCRIPTION_EXPIRY");
        const overrides = await mutate(seeded, duty, "SUBSCRIPTION_EXPIRY");
        const stateBeforeCall = await writes(seeded.accountId);
        await expect(
          persistence.close(closeInput(seeded, duty, "SUBSCRIPTION_EXPIRY", overrides)),
        ).rejects.toMatchObject({ code: "LIFECYCLE_AUTHORITY_LOST" });
        expect(await writes(seeded.accountId)).toEqual(stateBeforeCall);
        expect(stateBeforeCall.idempotency).toBe("0");
      },
    );
  });

  describe("CP-2 happy path", () => {
    const cases = LIFECYCLE_REASONS.flatMap((reason) =>
      (
        [
          ["FUNDED", "ACTIVE"],
          ["FUNDED", "LOCKED"],
          ["CHALLENGE", "ACTIVE"],
        ] as const
      ).map(([purpose, status]) => [reason, purpose, status] as const),
    );

    it.each(cases)(
      "%s settles on a %s %s account and links the attempt through G10",
      async (reason, purpose, status) => {
        const seeded =
          purpose === "FUNDED"
            ? await seedFundedAccount(status)
            : await seedChallengeAccount(status);
        const duty = await seedDuty(seeded, reason);
        const input = closeInput(seeded, duty, reason);
        const result = await persistence.close(input);
        expect(result).toMatchObject({ replayed: false, remainingVolume: "0.00000000" });
        const execution = (
          await db.client.query<Record<string, unknown>>(
            "SELECT close_reason,provider_reference,execution_type,net_realized_pnl::text FROM trade_executions WHERE id=$1",
            [input.executionId],
          )
        ).rows;
        expect(execution).toEqual([
          {
            close_reason: reason,
            provider_reference: duty.commandId,
            execution_type: "CLOSE",
            net_realized_pnl: "-2003.75000000",
          },
        ]);
        const state = await writes(seeded.accountId);
        expect(state.position).toEqual([
          { status: "CLOSED", open_volume: "0.00000000", version: "1" },
        ]);
        expect(state.account).toMatchObject({ balance: "97996.25000000" });
        expect(state.events).toBe("1");
        expect(await link(duty, input.executionId)).toEqual([{ outcome: "SETTLED" }]);
      },
    );

    // DEV-1: challenge settled metrics refuse a non-ACTIVE account, so a LOCKED challenge account
    // is refused before any write and its duty is preserved for the retry after an unlock.
    it.each(LIFECYCLE_REASONS)(
      "%s on a LOCKED challenge account is refused ACCOUNT_NOT_ACTIVE and writes nothing",
      async (reason) => {
        const seeded = await seedChallengeAccount("LOCKED");
        const duty = await seedDuty(seeded, reason);
        const before = await writes(seeded.accountId);
        await expect(persistence.close(closeInput(seeded, duty, reason))).rejects.toMatchObject({
          code: "ACCOUNT_NOT_ACTIVE",
        });
        expect(await writes(seeded.accountId)).toEqual(before);
      },
    );
  });

  describe("CP-3 session authority", () => {
    it.each([
      [
        "closed (outside every session)",
        {
          sessions: [
            {
              opensAt: "2026-10-05T00:00:00Z",
              closesAt: "2026-10-07T11:00:00Z",
              fridayClose: false,
            },
            {
              opensAt: "2026-10-08T00:00:00Z",
              closesAt: "2026-10-09T20:00:00Z",
              fridayClose: true,
            },
          ],
        },
      ],
      ["suspended", { suspended: true }],
      ["not yet valid", { validFrom: "2026-10-08T00:00:00Z" }],
      ["expired", { validUntil: "2026-10-07T12:00:00Z" }],
      [
        "contradictory",
        {
          sessions: [
            {
              opensAt: "2026-10-09T20:00:00Z",
              closesAt: "2026-10-05T00:00:00Z",
              fridayClose: true,
            },
          ],
        },
      ],
      ["absent", null],
    ] as const)(
      "a %s schedule throws FEED_UNAVAILABLE and writes nothing",
      async (_name, schedule) => {
        await db.client.query("TRUNCATE instrument_session_schedules CASCADE", []);
        await session(schedule as Partial<InstrumentSessionSchedule> | null);
        const seeded = await seedFundedAccount();
        const duty = await seedDuty(seeded, "SUBSCRIPTION_EXPIRY");
        const before = await writes(seeded.accountId);
        await expect(
          persistence.close(closeInput(seeded, duty, "SUBSCRIPTION_EXPIRY")),
        ).rejects.toMatchObject({ code: "FEED_UNAVAILABLE" });
        expect(await writes(seeded.accountId)).toEqual(before);
      },
    );

    it("an open session settles", async () => {
      const seeded = await seedFundedAccount();
      const duty = await seedDuty(seeded, "SUBSCRIPTION_EXPIRY");
      await expect(
        persistence.close(closeInput(seeded, duty, "SUBSCRIPTION_EXPIRY")),
      ).resolves.toMatchObject({ replayed: false });
    });
  });

  describe("CP-4 activity, clocks, snapshots and claims", () => {
    it.each(LIFECYCLE_REASONS)(
      "%s on a funded account records no activity, keeps the 30-day clock and normalizes the flat snapshot",
      async (reason) => {
        const seeded = await seedFundedAccount();
        const beforeFunded = (
          await db.client.query<Record<string, unknown>>(
            "SELECT last_closed_trade_at, inactivity_deadline_at FROM funded_accounts WHERE id=$1",
            [seeded.fundedId],
          )
        ).rows[0];
        const lifecycleBefore = (
          await db.client.query<Record<string, unknown>>(
            "SELECT state,version::text,last_qualifying_activity_at,inactivity_deadline_at FROM account_lifecycles WHERE id=$1",
            [seeded.lifecycleId],
          )
        ).rows[0];
        const duty = await seedDuty(seeded, reason);
        const lifecycleMid = (
          await db.client.query<Record<string, unknown>>(
            "SELECT state,version::text,last_qualifying_activity_at,inactivity_deadline_at FROM account_lifecycles WHERE id=$1",
            [seeded.lifecycleId],
          )
        ).rows[0];
        await persistence.close(closeInput(seeded, duty, reason));
        expect(
          (await db.client.query("SELECT 1 FROM account_activity_events", [])).rows,
        ).toHaveLength(0);
        expect(
          (
            await db.client.query<Record<string, unknown>>(
              "SELECT last_closed_trade_at, inactivity_deadline_at FROM funded_accounts WHERE id=$1",
              [seeded.fundedId],
            )
          ).rows[0],
        ).toEqual(beforeFunded);
        expect(
          (
            await db.client.query<Record<string, unknown>>(
              "SELECT state,version::text,last_qualifying_activity_at,inactivity_deadline_at FROM account_lifecycles WHERE id=$1",
              [seeded.lifecycleId],
            )
          ).rows[0],
        ).toEqual(lifecycleMid);
        void lifecycleBefore;
        const account = (
          await db.client.query<Record<string, unknown>>(
            "SELECT balance::text,equity_snapshot::text,floating_pnl_snapshot::text,used_margin_snapshot::text FROM trading_accounts WHERE id=$1",
            [seeded.accountId],
          )
        ).rows[0];
        expect(account).toEqual({
          balance: "97996.25000000",
          equity_snapshot: "97996.25000000",
          floating_pnl_snapshot: "0.00000000",
          used_margin_snapshot: "0.00000000",
        });
      },
    );

    it("a challenge account applies settled metrics", async () => {
      const seeded = await seedChallengeAccount();
      const duty = await seedDuty(seeded, "SUBSCRIPTION_EXPIRY");
      const input = closeInput(seeded, duty, "SUBSCRIPTION_EXPIRY", { grossRealizedPnl: "50" });
      await persistence.close(input);
      const aggregate = await db.client.query<{ total_net_profit: string }>(
        `SELECT a.total_net_profit::text FROM challenge_profit_aggregates a
           JOIN challenge_phase_attempts p ON p.id=a.challenge_phase_attempt_id
          WHERE p.trading_account_id=$1`,
        [seeded.accountId],
      );
      expect(aggregate.rows[0]!.total_net_profit).not.toBe("0.00000000");
    });

    it("the flat-floor challenge claim stays active for a lifecycle liquidation", async () => {
      const seeded = await seedChallengeAccount("ACTIVE", { daily: "99000", trailing: "96000" });
      const duty = await seedDuty(seeded, "SUBSCRIPTION_EXPIRY");
      const result = await persistence.close(closeInput(seeded, duty, "SUBSCRIPTION_EXPIRY"));
      expect(result.terminalBreach).toMatchObject({ claimed: true });
      expect(
        (
          await db.client.query("SELECT 1 FROM risk_breaches WHERE trading_account_id=$1", [
            seeded.accountId,
          ])
        ).rows,
      ).toHaveLength(1);
    });
  });

  describe("CP-5 replay", () => {
    it("the same command twice replays without a second debit or a fence", async () => {
      const seeded = await seedFundedAccount();
      const duty = await seedDuty(seeded, "SUBSCRIPTION_EXPIRY");
      const input = closeInput(seeded, duty, "SUBSCRIPTION_EXPIRY");
      const first = await persistence.close(input);
      const afterFirst = await writes(seeded.accountId);
      // The lease expired and the intent may have moved on: a committed close still replays.
      await setDatabaseRiskClock(db, new Date(LEASE_UNTIL.getTime() + MINUTE));
      const second = await persistence.close({ ...input, executionId: randomUUID() });
      expect(first.replayed).toBe(false);
      expect(second).toMatchObject({ replayed: true, executionId: first.executionId });
      expect(await writes(seeded.accountId)).toEqual(afterFirst);
    });
  });

  describe("CP-6 atomicity (V32)", () => {
    it("a failure after the execution insert rolls back every write and leaves the attempt PENDING", async () => {
      const seeded = await seedFundedAccount();
      const duty = await seedDuty(seeded, "SUBSCRIPTION_EXPIRY");
      const before = await writes(seeded.accountId);
      const outboxBefore = (
        await db.client.query("SELECT COUNT(*)::int AS n FROM outbox_messages", [])
      ).rows[0];
      await db.client.query(
        `CREATE FUNCTION p4_cp6_fail() RETURNS trigger LANGUAGE plpgsql AS
           $$ BEGIN RAISE EXCEPTION 'P4_CP6_FORCED_FAILURE'; END $$`,
        [],
      );
      await db.client.query(
        "CREATE TRIGGER p4_cp6_trigger BEFORE INSERT ON account_events FOR EACH ROW EXECUTE FUNCTION p4_cp6_fail()",
        [],
      );
      try {
        await expect(
          persistence.close(closeInput(seeded, duty, "SUBSCRIPTION_EXPIRY")),
        ).rejects.toMatchObject({ code: "PERSISTENCE_FAILURE" });
      } finally {
        await db.client.query("DROP TRIGGER p4_cp6_trigger ON account_events", []);
        await db.client.query("DROP FUNCTION p4_cp6_fail()", []);
      }
      expect(await writes(seeded.accountId)).toEqual(before);
      expect(
        (await db.client.query("SELECT COUNT(*)::int AS n FROM outbox_messages", [])).rows[0],
      ).toEqual(outboxBefore);
      expect(before.attempts).toEqual([{ outcome: "PENDING", trade_execution_id: null }]);
    });
  });

  describe("CP-7 race with a manual close", () => {
    it("exactly one of a manual and a lifecycle close commits", async () => {
      const seeded = await seedFundedAccount();
      const duty = await seedDuty(seeded, "SUBSCRIPTION_EXPIRY");
      const manual: PositionCloseInput = {
        ...closeInput(seeded, duty, "SUBSCRIPTION_EXPIRY"),
        clientCommandId: `manual:${seeded.positionId}`,
        reason: "MANUAL",
      };
      delete (manual as { lifecycleFence?: unknown }).lifecycleFence;
      const results = await Promise.allSettled([
        persistence.close(closeInput(seeded, duty, "SUBSCRIPTION_EXPIRY")),
        persistence.close(manual),
      ]);
      expect(results.filter((item) => item.status === "fulfilled")).toHaveLength(1);
      const rejected = results.find((item) => item.status === "rejected") as PromiseRejectedResult;
      expect(rejected.reason).toMatchObject({ code: "POSITION_NOT_OPEN" });
      const state = await writes(seeded.accountId);
      expect(state.executions).toBe("1");
      expect(state.account).toMatchObject({ balance: "97996.25000000" });
    });
  });

  describe("CP-8 day fence", () => {
    it("a fenced UTC day surfaces ACCOUNT_DAY_FENCED and writes nothing", async () => {
      const seeded = await seedFundedAccount();
      const duty = await seedDuty(seeded, "SUBSCRIPTION_EXPIRY");
      const before = await writes(seeded.accountId);
      await setDatabaseRiskClock(db, new Date("2026-10-07T23:59:00.000Z"));
      const error: unknown = await persistence
        .close(closeInput(seeded, duty, "SUBSCRIPTION_EXPIRY"))
        .catch((caught: unknown) => caught);
      expect(String((error as Error).cause)).toContain("ACCOUNT_DAY_FENCED");
      expect(await writes(seeded.accountId)).toEqual(before);
    });
  });
});
