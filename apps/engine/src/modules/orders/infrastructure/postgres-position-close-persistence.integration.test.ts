import { plantFundedAccount, setDatabaseRiskClock } from "@propfirm/database/test-utils";
import { randomUUID } from "node:crypto";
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

  it("ENG-INERT-close settles an unmapped funded account and keeps the old 30-day update", async () => {
    const { input, fundedId } = await seedFunded();
    await persistence.close({ ...input, reason: "MANUAL" });
    expect(await financialState(input)).toMatchObject({ position_status: "CLOSED" });
    expect(await fundedOldOwnerState(fundedId)).toEqual({
      last_closed_trade_at: EXECUTED_AT,
      inactivity_deadline_at: THIRTY_DAYS,
    });
    expect(await lifecycleTableCounts()).toEqual({
      account_lifecycles: "0",
      account_lifecycle_accounts: "0",
      account_lifecycle_holds: "0",
      account_activity_events: "0",
      account_liquidation_intents: "0",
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
      // The old owner still writes its own 30-day deadline on a full close, and only then.
      const old = await fundedOldOwnerState(fundedId);
      expect(old.inactivity_deadline_at?.getTime() === THIRTY_DAYS.getTime()).toBe(volume === "1");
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
