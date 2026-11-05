import { setDatabaseRiskClock } from "@propfirm/database/test-utils";
import { queryBalanceFixture } from "@propfirm/database/test-utils";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { withTransaction } from "@propfirm/database";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  insertChallengeCheckoutFixture,
  resetDatabaseTables,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  ApplyChallengeSettledExecutionMetrics,
  RecordChallengeNewsViolation,
} from "../application/index.js";
import type { NewsInstrumentRelevancePort } from "../domain/index.js";
import type { ChallengeNewsBreachEvidence } from "../../risk/application/index.js";
import { claimChallengeTerminalBreachInTransaction } from "../../risk/infrastructure/index.js";
import { DrizzleChallengeNewsViolationPersistence } from "./drizzle-news-violation-persistence.js";
import { DrizzleChallengeSettledExecutionMetrics } from "./drizzle-settled-execution-metrics.js";
import { PostgresPositionClosePersistence } from "../../orders/infrastructure/postgres-position-close-persistence.js";

const USER_ID = "60000000-0000-4000-8000-000000000001";
const STARTED_AT = new Date("2026-08-30T10:00:00.000Z");
const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);

interface Lifecycle {
  readonly challengeId: string;
  readonly phaseId: string;
  readonly attemptId: string;
  readonly tradingAccountId: string;
}

describe("Day 16 Challenge-rule persistence against PostgreSQL", () => {
  let testDatabase: IsolatedTestDatabase;

  beforeAll(async () => {
    const config = loadDatabaseToolingConfig();
    testDatabase = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(config),
      migrationsFolder,
    });
  }, 30_000);

  beforeEach(async () => {
    await setDatabaseRiskClock(testDatabase, STARTED_AT);
    await testDatabase.client.query(
      `INSERT INTO users
         (id, display_number, email_normalized, email_original, status, created_at, updated_at)
       VALUES ($1, 160001, 'day16@example.test', 'Day16@example.test', 'ACTIVE', $2, $2)`,
      [USER_ID, STARTED_AT],
    );
  });

  afterEach(async () => resetDatabaseTables(testDatabase));

  afterAll(async () => {
    if (testDatabase !== undefined) {
      await testDatabase.close();
      await testDatabase.destroy();
    }
  }, 30_000);

  async function seedLifecycle(label: string): Promise<Lifecycle> {
    const productId = randomUUID();
    const orderId = randomUUID();
    const challengeId = randomUUID();
    const phaseId = randomUUID();
    const attemptId = randomUUID();
    const tradingAccountId = randomUUID();
    const snapshot = { dailyLossPercent: "2", maxDrawdownPercent: "4" };
    await testDatabase.client.query(
      `INSERT INTO challenge_products
         (id, product_version, challenge_type, account_size, base_price, currency, status,
          created_at, updated_at)
       VALUES ($1, 1, 'ONE_STEP', '100000', '100', 'USD', 'ACTIVE', $2, $2)`,
      [productId, STARTED_AT],
    );
    const checkoutId = await insertChallengeCheckoutFixture(testDatabase, {
      userId: USER_ID,
      challengeProductId: productId,
      productSnapshot: snapshot,
      unitBaseAmount: "100.00000000",
      unitFinalAmount: "100.00000000",
      createdAt: STARTED_AT,
    });
    await testDatabase.client.query(
      `INSERT INTO challenge_orders
         (id, public_order_id, checkout_id, user_id, challenge_product_id, product_snapshot, base_amount,
          final_amount, currency, code_application_type, status, created_at, updated_at, completed_at)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, '100', '100', 'USD', 'NONE', 'COMPLETED',
               $7, $7, $7)`,
      [
        orderId,
        `PF-D16-${label}`,
        checkoutId,
        USER_ID,
        productId,
        JSON.stringify(snapshot),
        STARTED_AT,
      ],
    );
    await testDatabase.client.query(
      `INSERT INTO challenges
         (id, user_id, challenge_order_id, challenge_type, original_account_size,
          product_version, current_phase_number, status, created_at, version)
       VALUES ($1, $2, $3, 'ONE_STEP', '100000', 1, 1, 'ACTIVE', $4, 1)`,
      [challengeId, USER_ID, orderId, STARTED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO challenge_phases
         (id, challenge_id, phase_number, rule_snapshot, profit_target_pct, status, created_at)
       VALUES ($1, $2, 1, $3::jsonb, '15', 'ACTIVE', $4)`,
      [phaseId, challengeId, JSON.stringify(snapshot), STARTED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO trading_accounts
         (id, user_id, public_account_id, purpose, currency, starting_balance, balance,
          equity_snapshot, floating_pnl_snapshot, realized_pnl_snapshot, used_margin_snapshot,
          status, rule_snapshot, rule_snapshot_version, created_at, updated_at, activated_at, version)
       VALUES ($1, $2, $3, 'CHALLENGE', 'USD', '100000', '100000', '100000', '0', '0', '0',
               'ACTIVE', $4::jsonb, 1, $5, $5, $5, 1)`,
      [tradingAccountId, USER_ID, `D16-${label}`, JSON.stringify(snapshot), STARTED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO challenge_phase_attempts
         (id, challenge_phase_id, attempt_number, trading_account_id, public_account_id,
          base_public_number, started_at, deadline_at, status, created_at, version)
       VALUES ($1, $2, 1, $3, $4, 160001, $5, $6, 'ACTIVE', $5, 1)`,
      [
        attemptId,
        phaseId,
        tradingAccountId,
        `D16-${label}`,
        STARTED_AT,
        new Date("2026-09-29T10:00:00Z"),
      ],
    );
    await testDatabase.client.query(
      `INSERT INTO challenge_profit_aggregates
         (challenge_phase_attempt_id, total_net_profit, highest_profitable_day,
          consistency_pct, updated_at, version)
       VALUES ($1, 0, 0, NULL, $2, 0)`,
      [attemptId, STARTED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO challenge_scalping_aggregates
         (challenge_phase_attempt_id, scalping_realized_net_profit, total_net_profit,
          scalping_pct, completion_hold, updated_at, version)
       VALUES ($1, 0, 0, NULL, false, $2, 0)`,
      [attemptId, STARTED_AT],
    );
    return { challengeId, phaseId, attemptId, tradingAccountId };
  }

  async function seedExecution(
    lifecycle: Lifecycle,
    netPnl: string,
    executedAt: Date,
    holdingMs: number,
  ): Promise<string> {
    const positionId = randomUUID();
    const executionId = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO positions
         (id, trading_account_id, symbol, side, initial_volume, open_volume, entry_price,
          opened_at, status, version)
       VALUES ($1, $2, 'EURUSD', 'BUY', '1', '1', '1.1', $3, 'OPEN', 0)`,
      [positionId, lifecycle.tradingAccountId, new Date(executedAt.getTime() - holdingMs)],
    );
    await testDatabase.client.query(
      `INSERT INTO trade_executions
         (id, trading_account_id, position_id, execution_type, symbol, side, volume,
          spread_markup_points, slippage_points, execution_price, commission, swap,
          gross_realized_pnl, net_realized_pnl, executed_at, created_at)
       VALUES ($1, $2, $3, 'PARTIAL_CLOSE', 'EURUSD', 'SELL', '0.1', 0, 0, '1.2', 0, 0,
               $4, $4, $5, $5)`,
      [executionId, lifecycle.tradingAccountId, positionId, netPnl, executedAt],
    );
    return executionId;
  }

  function metrics() {
    return new ApplyChallengeSettledExecutionMetrics(
      new DrizzleChallengeSettledExecutionMetrics(testDatabase.client, {
        brokerTradingDay: (instant) => instant.toISOString().slice(0, 10),
      }),
    );
  }

  it("BR003 first settlement uses the purchased version-3 null duration without creating a deadline", async () => {
    const lifecycle = await seedLifecycle("UNLIMITED");
    const rule = (
      await testDatabase.client.query<{ id: string; model_id: string }>(
        "SELECT id,model_id FROM challenge_model_rule_versions WHERE rule_version=3",
        [],
      )
    ).rows[0]!;
    await testDatabase.client.query(
      "UPDATE challenges SET challenge_model_id=$2,model_rule_version_id=$3 WHERE id=$1",
      [lifecycle.challengeId, rule.model_id, rule.id],
    );
    await testDatabase.client.query(
      "UPDATE challenge_phases SET rule_snapshot=rule_snapshot || '{\"durationDays\":null}'::jsonb WHERE id=$1",
      [lifecycle.phaseId],
    );
    await testDatabase.client.query(
      "UPDATE challenge_phase_attempts SET started_at=NULL,deadline_at=NULL WHERE id=$1",
      [lifecycle.attemptId],
    );
    const at = new Date("2026-08-30T12:00:00Z");
    await metrics().execute(await seedExecution(lifecycle, "1000", at, 300000));
    expect(
      (
        await testDatabase.client.query(
          "SELECT started_at,deadline_at FROM challenge_phase_attempts WHERE id=$1",
          [lifecycle.attemptId],
        )
      ).rows,
    ).toEqual([{ started_at: at, deadline_at: null }]);
    expect(
      (
        await testDatabase.client.query(
          "SELECT rule_snapshot->'durationDays' AS duration FROM challenge_phases WHERE id=$1",
          [lifecycle.phaseId],
        )
      ).rows,
    ).toEqual([{ duration: null }]);
  });

  it("keeps the one-step EOD daily reference fixed when profitable trades settle intraday", async () => {
    const lifecycle = await seedLifecycle("ONE-STEP-EOD");
    await queryBalanceFixture(
      testDatabase,
      lifecycle.tradingAccountId,
      `UPDATE trading_accounts SET rule_snapshot=rule_snapshot || '{"dailyReferenceMode":"EOD_CLOSED_BALANCE","businessModel":"ONE_STEP_2026_10"}'::jsonb,balance=101000 WHERE id=$1`,
      [lifecycle.tradingAccountId],
    );
    await testDatabase.client.query(
      `INSERT INTO daily_risk_states (id,trading_account_id,broker_trading_day,reference_balance,reference_equity,daily_reference,daily_floor,reference_source,captured_at,rule_snapshot_version) VALUES ($1,$2,'2026-08-30',100000,100000,100000,98000,'STARTING_BALANCE',$3,1)`,
      [randomUUID(), lifecycle.tradingAccountId, STARTED_AT],
    );
    const execution = await seedExecution(
      lifecycle,
      "1000",
      new Date("2026-08-30T12:00:00Z"),
      300000,
    );
    await metrics().execute(execution);
    const daily = await testDatabase.client.query<{ daily_reference: string; daily_floor: string }>(
      "SELECT daily_reference,daily_floor FROM daily_risk_states WHERE trading_account_id=$1",
      [lifecycle.tradingAccountId],
    );
    expect(daily.rows[0]).toEqual({
      daily_reference: "100000.00000000",
      daily_floor: "98000.00000000",
    });
  });

  async function seedTrailing(
    lifecycle: Lifecycle,
    mode: "EOD_EQUITY" | "EOD_CLOSED_BALANCE",
    highest = "100000",
    floor = "96000",
  ) {
    await testDatabase.client.query(
      `UPDATE trading_accounts SET rule_snapshot=rule_snapshot || $2::jsonb WHERE id=$1`,
      [
        lifecycle.tradingAccountId,
        JSON.stringify({ dailyReferenceMode: mode, businessModel: "ONE_STEP_2026_10" }),
      ],
    );
    await testDatabase.client.query(
      `INSERT INTO drawdown_states
         (trading_account_id,drawdown_type,highest_balance,reference_balance,current_floor,
          rule_percent,updated_at,version)
       VALUES ($1,'TRAILING_BALANCE',$2,NULL,$3,'4',$4,0)`,
      [lifecycle.tradingAccountId, highest, floor, STARTED_AT],
    );
  }
  async function setBalance(lifecycle: Lifecycle, balance: string) {
    await queryBalanceFixture(
      testDatabase,
      lifecycle.tradingAccountId,
      "UPDATE trading_accounts SET balance=$2 WHERE id=$1",
      [lifecycle.tradingAccountId, balance],
    );
  }
  async function trailing(lifecycle: Lifecycle) {
    return (
      await testDatabase.client.query<{
        highest_balance: string;
        current_floor: string;
        version: string;
      }>(
        `SELECT highest_balance::text,current_floor::text,version::text FROM drawdown_states
          WHERE trading_account_id=$1`,
        [lifecycle.tradingAccountId],
      )
    ).rows[0];
  }
  const noon = (minute: number) => new Date(Date.UTC(2026, 7, 30, 12, minute));

  it("EF-RAT-1 keeps the EOD-equity daily reference fixed intraday and raises H from the first realized peak", async () => {
    const lifecycle = await seedLifecycle("ONE-STEP-EOD-EQ");
    await seedTrailing(lifecycle, "EOD_EQUITY");
    await setBalance(lifecycle, "101000");
    await testDatabase.client.query(
      `INSERT INTO daily_risk_states (id,trading_account_id,broker_trading_day,reference_balance,reference_equity,daily_reference,daily_floor,reference_source,captured_at,rule_snapshot_version) VALUES ($1,$2,'2026-08-30',100000,100500,100500,98500,'EOD_MAX',$3,1)`,
      [randomUUID(), lifecycle.tradingAccountId, STARTED_AT],
    );
    await metrics().execute(await seedExecution(lifecycle, "1000", noon(0), 300000));
    const daily = await testDatabase.client.query<{ daily_reference: string; daily_floor: string }>(
      "SELECT daily_reference,daily_floor FROM daily_risk_states WHERE trading_account_id=$1",
      [lifecycle.tradingAccountId],
    );
    // No intraday daily ratchet: neither the reference nor the floor follows the settled balance.
    expect(daily.rows).toEqual([
      { daily_reference: "100500.00000000", daily_floor: "98500.00000000" },
    ]);
    // D3: H is the first committed realized peak and the floor is H - 0.04S (S = 100000).
    expect(await trailing(lifecycle)).toEqual({
      highest_balance: "101000.00000000",
      current_floor: "97000.00000000",
      version: "1",
    });
  });

  it("EF-RAT-2 a retracement keeps H and its floor; a later higher peak raises it again", async () => {
    const lifecycle = await seedLifecycle("RAT-RETRACE");
    await seedTrailing(lifecycle, "EOD_EQUITY");
    await setBalance(lifecycle, "102000");
    await metrics().execute(await seedExecution(lifecycle, "2000", noon(0), 300000));
    await setBalance(lifecycle, "100500");
    await metrics().execute(await seedExecution(lifecycle, "-1500", noon(1), 300000));
    expect(await trailing(lifecycle)).toEqual({
      highest_balance: "102000.00000000",
      current_floor: "98000.00000000",
      version: "1",
    });
    await setBalance(lifecycle, "103000.00000001");
    await metrics().execute(await seedExecution(lifecycle, "2500", noon(2), 300000));
    expect(await trailing(lifecycle)).toEqual({
      highest_balance: "103000.00000001",
      current_floor: "99000.00000001",
      version: "2",
    });
  });

  it("EF-RAT-3 an equal closed balance is not a strictly higher peak: no write, no version bump", async () => {
    const lifecycle = await seedLifecycle("RAT-EQUAL");
    await seedTrailing(lifecycle, "EOD_EQUITY", "101000", "97000");
    await setBalance(lifecycle, "101000");
    await metrics().execute(await seedExecution(lifecycle, "1", noon(0), 300000));
    expect(await trailing(lifecycle)).toEqual({
      highest_balance: "101000.00000000",
      current_floor: "97000.00000000",
      version: "0",
    });
  });

  it("EF-RAT-4 H is durable: a new Engine instance never rebuilds it from today's lower balance", async () => {
    const lifecycle = await seedLifecycle("RAT-RESTART");
    await seedTrailing(lifecycle, "EOD_EQUITY");
    await setBalance(lifecycle, "104000");
    await metrics().execute(await seedExecution(lifecycle, "4000", noon(0), 300000));
    await setBalance(lifecycle, "99000");
    // A fresh persistence instance (restart) settles a loss: H and its floor are unchanged.
    await metrics().execute(await seedExecution(lifecycle, "-5000", noon(1), 300000));
    expect(await trailing(lifecycle)).toMatchObject({
      highest_balance: "104000.00000000",
      current_floor: "100000.00000000",
    });
  });

  it("EF-RAT-5 an account on the closed-balance mode is never touched by the EQUITY ratchet", async () => {
    const lifecycle = await seedLifecycle("RAT-CLOSED");
    await seedTrailing(lifecycle, "EOD_CLOSED_BALANCE");
    await setBalance(lifecycle, "105000");
    await metrics().execute(await seedExecution(lifecycle, "5000", noon(0), 300000));
    expect(await trailing(lifecycle)).toEqual({
      highest_balance: "100000.00000000",
      current_floor: "96000.00000000",
      version: "0",
    });
  });

  it("EF-RAT-6 an admin balance change does not ratchet, and a missing trailing row fails closed", async () => {
    const lifecycle = await seedLifecycle("RAT-ADMIN");
    await seedTrailing(lifecycle, "EOD_EQUITY");
    await setBalance(lifecycle, "110000");
    expect(await trailing(lifecycle)).toMatchObject({ highest_balance: "100000.00000000" });
    await testDatabase.client.query("DELETE FROM drawdown_states WHERE trading_account_id=$1", [
      lifecycle.tradingAccountId,
    ]);
    await expect(
      metrics().execute(await seedExecution(lifecycle, "1", noon(0), 300000)),
    ).rejects.toMatchObject({ code: "PROJECTION_STATE_MISSING" });
  });

  it("settles partial and full closes atomically, starts the clock, and retains the intraday closed-balance high", async () => {
    const lifecycle = await seedLifecycle("SETTLEMENT");
    const positionId = randomUUID();
    await testDatabase.client.query(
      `UPDATE challenge_phase_attempts SET started_at=NULL,deadline_at=NULL WHERE id=$1`,
      [lifecycle.attemptId],
    );
    await testDatabase.client.query(
      `UPDATE challenge_phases SET rule_snapshot=rule_snapshot || '{"durationDays":30}'::jsonb WHERE id=$1`,
      [lifecycle.phaseId],
    );
    await testDatabase.client.query(
      `INSERT INTO positions
         (id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,opened_at,status,version)
       VALUES ($1,$2,'EURUSD','BUY','1','1','1.1',$3,'OPEN',0)`,
      [positionId, lifecycle.tradingAccountId, STARTED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO trade_executions
         (id,trading_account_id,position_id,execution_type,symbol,side,volume,
          spread_markup_points,slippage_points,execution_price,commission,swap,
          executed_at,created_at,required_margin)
       VALUES ($1,$2,$3,'OPEN','EURUSD','BUY','1',0,0,'1.1','2',0,$4,$4,'1000')`,
      [randomUUID(), lifecycle.tradingAccountId, positionId, STARTED_AT],
    );
    const persistence = new PostgresPositionClosePersistence(
      testDatabase.client,
      new DrizzleChallengeSettledExecutionMetrics(testDatabase.client, {
        brokerTradingDay: (instant) => instant.toISOString().slice(0, 10),
      }),
    );
    const firstAt = new Date("2026-08-30T12:00:00.000Z");
    const base = {
      accountId: lifecycle.tradingAccountId,
      positionId,
      volume: "0.5",
      expectedOpenVolume: "1",
      expectedPositionVersion: 0n,
      rawProviderBid: "1.102",
      rawProviderAsk: "1.1021",
      effectiveBid: "1.102",
      effectiveAsk: "1.1021",
      spreadMarkupPoints: "0",
      slippagePoints: "0",
      baseExecutionPrice: "1.102",
      executionPrice: "1.102",
      closingCommission: "1",
      provider: "TEST",
      providerTimestamp: firstAt,
      executedAt: firstAt,
    } as const;
    const first = await persistence.close({
      ...base,
      clientCommandId: "close-1",
      executionId: randomUUID(),
      grossRealizedPnl: "100",
    });
    expect(first.netRealizedPnl).toBe("98.00000000");
    expect(first.balance).toBe("100098.00000000");
    expect(first.remainingVolume).toBe("0.50000000");
    expect(first.dailyRiskState?.dailyReference).toBe("100098.00000000");
    const replayed = await persistence.close({
      ...base,
      clientCommandId: "close-1",
      executionId: randomUUID(),
      grossRealizedPnl: "100",
    });
    expect(replayed.replayed).toBe(true);
    expect(replayed.executionId).toBe(first.executionId);
    const second = await persistence.close({
      ...base,
      clientCommandId: "close-2",
      executionId: randomUUID(),
      expectedOpenVolume: "0.5",
      expectedPositionVersion: 1n,
      grossRealizedPnl: "-50",
      executedAt: new Date("2026-08-30T13:00:00.000Z"),
    });
    expect(second.balance).toBe("100046.00000000");
    expect(second.remainingVolume).toBe("0.00000000");
    expect(second.dailyRiskState?.dailyReference).toBe("100098.00000000");
    const state = await testDatabase.client.query<
      {
        started_at: Date | null;
        deadline_at: Date | null;
        status: string;
        open_volume: string;
      } & Record<string, unknown>
    >(
      `SELECT attempt.started_at,attempt.deadline_at,position.status,position.open_volume
         FROM challenge_phase_attempts attempt CROSS JOIN positions position
        WHERE attempt.id=$1 AND position.id=$2`,
      [lifecycle.attemptId, positionId],
    );
    expect(state.rows[0]?.started_at).toEqual(firstAt);
    expect(state.rows[0]?.deadline_at).toEqual(new Date("2026-09-29T12:00:00.000Z"));
    expect(state.rows[0]?.status).toBe("CLOSED");
    expect(state.rows[0]?.open_volume).toBe("0.00000000");
  });

  it.each([
    ["STOP_LOSS", "SL", "STOP_LOSS"],
    ["TAKE_PROFIT", "TP", "TAKE_PROFIT"],
  ] as const)(
    "settles %s through the close transaction exactly once",
    async (reason, executionType, slippageCategory) => {
      const lifecycle = await seedLifecycle(`AUTO-${executionType}`);
      const positionId = randomUUID();
      const openedAt = new Date("2026-08-30T11:00:00.000Z");
      const executedAt = new Date("2026-08-30T12:00:00.000Z");
      await testDatabase.client.query(
        `INSERT INTO positions
           (id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,
            stop_loss,take_profit,opened_at,status,version)
         VALUES ($1,$2,'EURUSD','BUY','1','1','1.1','1.09','1.12',$3,'OPEN',0)`,
        [positionId, lifecycle.tradingAccountId, openedAt],
      );
      await testDatabase.client.query(
        `INSERT INTO trade_executions
           (id,trading_account_id,position_id,execution_type,symbol,side,volume,
            spread_markup_points,slippage_points,execution_price,commission,swap,
            executed_at,created_at,required_margin)
         VALUES ($1,$2,$3,'OPEN','EURUSD','BUY','1',0,0,'1.1','2',0,$4,$4,'1000')`,
        [randomUUID(), lifecycle.tradingAccountId, positionId, openedAt],
      );
      const persistence = new PostgresPositionClosePersistence(
        testDatabase.client,
        new DrizzleChallengeSettledExecutionMetrics(testDatabase.client, {
          brokerTradingDay: (instant) => instant.toISOString().slice(0, 10),
        }),
      );
      const input = {
        accountId: lifecycle.tradingAccountId,
        positionId,
        clientCommandId: `protection:${positionId}:0:${reason}`,
        executionId: randomUUID(),
        volume: "1",
        grossRealizedPnl: reason === "STOP_LOSS" ? "-100" : "200",
        expectedPositionVersion: 0n,
        expectedOpenVolume: "1",
        rawProviderBid: "1.09",
        rawProviderAsk: "1.0902",
        effectiveBid: "1.09",
        effectiveAsk: "1.0902",
        spreadMarkupPoints: "0",
        slippagePoints: "0",
        baseExecutionPrice: "1.09",
        executionPrice: "1.09",
        closingCommission: "1",
        provider: "TEST",
        providerTimestamp: executedAt,
        executedAt,
        reason,
      } as const;
      const settled = await persistence.close(input);
      const replay = await persistence.close({ ...input, executionId: randomUUID() });
      expect(replay).toMatchObject({ replayed: true, executionId: settled.executionId });

      const evidence = await testDatabase.client.query<
        {
          execution_type: string;
          slippage_category: string | null;
          position_status: string;
          settlement_events: string;
          settlement_outbox: string;
          balance: string;
        } & Record<string, unknown>
      >(
        `SELECT execution.execution_type,execution.slippage_category,
                position.status AS position_status,account.balance,
                (SELECT COUNT(*)::text FROM account_events
                  WHERE trading_account_id=$1 AND event_type='PositionSettlementRecorded') AS settlement_events,
                (SELECT COUNT(*)::text FROM outbox_messages
                  WHERE aggregate_id=execution.id AND event_type='PositionSettlementRecorded') AS settlement_outbox
           FROM trade_executions execution
           JOIN positions position ON position.id=execution.position_id
           JOIN trading_accounts account ON account.id=execution.trading_account_id
          WHERE execution.id=$2`,
        [lifecycle.tradingAccountId, settled.executionId],
      );
      expect(evidence.rows[0]).toMatchObject({
        execution_type: executionType,
        slippage_category: slippageCategory,
        position_status: "CLOSED",
        settlement_events: "1",
        settlement_outbox: "1",
      });
    },
  );

  it("settles terminal breach liquidation without reopening challenge qualification metrics", async () => {
    const lifecycle = await seedLifecycle("BREACH-LIQUIDATION");
    const positionId = randomUUID();
    const openedAt = new Date("2026-08-30T11:00:00.000Z");
    const liquidatedAt = new Date("2026-08-30T12:00:00.000Z");
    await testDatabase.client.query(
      `INSERT INTO positions
         (id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,
          opened_at,status,version)
       VALUES ($1,$2,'EURUSD','BUY','1','1','1.1',$3,'OPEN',0)`,
      [positionId, lifecycle.tradingAccountId, openedAt],
    );
    await testDatabase.client.query(
      `INSERT INTO trade_executions
         (id,trading_account_id,position_id,execution_type,symbol,side,volume,
          spread_markup_points,slippage_points,execution_price,commission,swap,
          executed_at,created_at,required_margin)
       VALUES ($1,$2,$3,'OPEN','EURUSD','BUY','1',0,0,'1.1','2',0,$4,$4,'1000')`,
      [randomUUID(), lifecycle.tradingAccountId, positionId, openedAt],
    );
    await testDatabase.client.query(
      `UPDATE trading_accounts
          SET status='BREACH_PROCESSING',lock_reason='CHALLENGE_TERMINAL_RISK',version=version+1
        WHERE id=$1`,
      [lifecycle.tradingAccountId],
    );
    const persistence = new PostgresPositionClosePersistence(
      testDatabase.client,
      new DrizzleChallengeSettledExecutionMetrics(testDatabase.client, {
        brokerTradingDay: (instant) => instant.toISOString().slice(0, 10),
      }),
    );
    const input = {
      accountId: lifecycle.tradingAccountId,
      positionId,
      clientCommandId: `breach-liquidation:${positionId}`,
      executionId: randomUUID(),
      volume: "1",
      grossRealizedPnl: "-100",
      expectedPositionVersion: 0n,
      expectedOpenVolume: "1",
      rawProviderBid: "1.099",
      rawProviderAsk: "1.0992",
      effectiveBid: "1.099",
      effectiveAsk: "1.0992",
      spreadMarkupPoints: "0",
      slippagePoints: "0",
      baseExecutionPrice: "1.099",
      executionPrice: "1.099",
      closingCommission: "1",
      provider: "TEST",
      providerTimestamp: liquidatedAt,
      executedAt: liquidatedAt,
      reason: "BREACH_LIQUIDATION",
    } as const;

    const settled = await persistence.close(input);
    const replayed = await persistence.close({ ...input, executionId: randomUUID() });
    expect(settled).toMatchObject({
      balance: "99897.00000000",
      remainingVolume: "0.00000000",
      dailyRiskState: null,
      replayed: false,
    });
    expect(replayed).toMatchObject({ executionId: settled.executionId, replayed: true });
    const evidence = await testDatabase.client.query<
      {
        account_status: string;
        position_status: string;
        qualification_rows: string;
        settlement_events: string;
      } & Record<string, unknown>
    >(
      `SELECT account.status AS account_status,position.status AS position_status,
              (SELECT COUNT(*)::text FROM challenge_daily_profit
                WHERE challenge_phase_attempt_id=$3) AS qualification_rows,
              (SELECT COUNT(*)::text FROM account_events
                WHERE trading_account_id=$1 AND event_type='PositionSettlementRecorded') AS settlement_events
         FROM trading_accounts account
         JOIN positions position ON position.trading_account_id=account.id
        WHERE account.id=$1 AND position.id=$2`,
      [lifecycle.tradingAccountId, positionId, lifecycle.attemptId],
    );
    expect(evidence.rows[0]).toEqual({
      account_status: "BREACH_PROCESSING",
      position_status: "CLOSED",
      qualification_rows: "0",
      settlement_events: "1",
    });
  });

  it("serializes simultaneous manual and protective closes into one durable settlement", async () => {
    const lifecycle = await seedLifecycle("CLOSE-RACE");
    const positionId = randomUUID();
    const openedAt = new Date("2026-08-30T11:00:00.000Z");
    const executedAt = new Date("2026-08-30T12:00:00.000Z");
    await testDatabase.client.query(
      `INSERT INTO positions
         (id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,
          stop_loss,take_profit,opened_at,status,version)
       VALUES ($1,$2,'EURUSD','BUY','1','1','1.1','1.09','1.12',$3,'OPEN',0)`,
      [positionId, lifecycle.tradingAccountId, openedAt],
    );
    await testDatabase.client.query(
      `INSERT INTO trade_executions
         (id,trading_account_id,position_id,execution_type,symbol,side,volume,
          spread_markup_points,slippage_points,execution_price,commission,swap,
          executed_at,created_at,required_margin)
       VALUES ($1,$2,$3,'OPEN','EURUSD','BUY','1',0,0,'1.1','2',0,$4,$4,'1000')`,
      [randomUUID(), lifecycle.tradingAccountId, positionId, openedAt],
    );
    const persistence = new PostgresPositionClosePersistence(
      testDatabase.client,
      new DrizzleChallengeSettledExecutionMetrics(testDatabase.client, {
        brokerTradingDay: (instant) => instant.toISOString().slice(0, 10),
      }),
    );
    const base = {
      accountId: lifecycle.tradingAccountId,
      positionId,
      volume: "1",
      grossRealizedPnl: "100",
      expectedPositionVersion: 0n,
      expectedOpenVolume: "1",
      rawProviderBid: "1.11",
      rawProviderAsk: "1.1102",
      effectiveBid: "1.11",
      effectiveAsk: "1.1102",
      spreadMarkupPoints: "0",
      slippagePoints: "0",
      baseExecutionPrice: "1.11",
      executionPrice: "1.11",
      closingCommission: "1",
      provider: "TEST",
      providerTimestamp: executedAt,
      executedAt,
    } as const;
    const outcomes = await Promise.allSettled([
      persistence.close({
        ...base,
        clientCommandId: "manual-race",
        executionId: randomUUID(),
        reason: "MANUAL",
      }),
      persistence.close({
        ...base,
        clientCommandId: `protection:${positionId}:0:STOP_LOSS`,
        executionId: randomUUID(),
        reason: "STOP_LOSS",
      }),
    ]);
    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome.status === "rejected")).toHaveLength(1);

    const state = await testDatabase.client.query<
      {
        balance: string;
        realized_pnl_snapshot: string;
        close_count: string;
        settlement_events: string;
        settlement_outbox: string;
      } & Record<string, unknown>
    >(
      `SELECT account.balance,account.realized_pnl_snapshot,
              (SELECT COUNT(*)::text FROM trade_executions
                WHERE trading_account_id=account.id AND execution_type IN ('CLOSE','SL')) AS close_count,
              (SELECT COUNT(*)::text FROM account_events
                WHERE trading_account_id=account.id AND event_type='PositionSettlementRecorded') AS settlement_events,
              (SELECT COUNT(*)::text FROM outbox_messages
                WHERE event_type='PositionSettlementRecorded') AS settlement_outbox
         FROM trading_accounts account WHERE account.id=$1`,
      [lifecycle.tradingAccountId],
    );
    expect(state.rows[0]).toEqual({
      balance: "100097.00000000",
      realized_pnl_snapshot: "97.00000000",
      close_count: "1",
      settlement_events: "1",
      settlement_outbox: "1",
    });
  });

  async function projectionState(attemptId: string) {
    const result = await testDatabase.client.query<
      {
        daily_realized_net_pnl: string;
        trade_count: string;
        daily_version: string;
        total_net_profit: string;
        highest_profitable_day: string;
        consistency_pct: string | null;
        profit_version: string;
        scalping_realized_net_profit: string;
        scalping_pct: string | null;
        completion_hold: boolean;
        scalping_version: string;
        idempotency_count: string;
      } & Record<string, unknown>
    >(
      `SELECT dp.realized_net_pnl AS daily_realized_net_pnl,
              dp.trade_count::text, dp.version::text AS daily_version,
              pa.total_net_profit, pa.highest_profitable_day, pa.consistency_pct,
              pa.version::text AS profit_version,
              sa.scalping_realized_net_profit, sa.scalping_pct, sa.completion_hold,
              sa.version::text AS scalping_version,
              (SELECT COUNT(*)::text FROM idempotency_records
                WHERE scope = 'CHALLENGE_SETTLED_EXECUTION_METRICS') AS idempotency_count
         FROM challenge_daily_profit dp
         JOIN challenge_profit_aggregates pa USING (challenge_phase_attempt_id)
         JOIN challenge_scalping_aggregates sa USING (challenge_phase_attempt_id)
        WHERE dp.challenge_phase_attempt_id = $1`,
      [attemptId],
    );
    return result.rows[0];
  }

  it("starts the phase clock atomically at the earliest closed trade", async () => {
    const lifecycle = await seedLifecycle("FIRST-CLOSE-CLOCK");
    await testDatabase.client.query(
      `UPDATE challenge_phase_attempts SET started_at=NULL,deadline_at=NULL WHERE id=$1`,
      [lifecycle.attemptId],
    );
    await testDatabase.client.query(
      `UPDATE challenge_phases
          SET rule_snapshot='{"durationDays":30,"dailyLossPercent":"2"}'::jsonb
        WHERE id=$1`,
      [lifecycle.phaseId],
    );
    const earlierAt = new Date("2026-08-30T12:00:00.000Z");
    const laterAt = new Date("2026-08-30T12:01:00.000Z");
    const later = await seedExecution(lifecycle, "100", laterAt, 60_000);
    const earlier = await seedExecution(lifecycle, "100", earlierAt, 60_000);
    const before = await testDatabase.client.query<{
      started_at: Date | null;
      deadline_at: Date | null;
    }>(`SELECT started_at,deadline_at FROM challenge_phase_attempts WHERE id=$1`, [
      lifecycle.attemptId,
    ]);
    expect(before.rows[0]).toEqual({ started_at: null, deadline_at: null });

    const apply = metrics();
    await Promise.all([apply.execute(later), apply.execute(earlier)]);
    const after = await testDatabase.client.query<{
      started_at: Date | null;
      deadline_at: Date | null;
    }>(`SELECT started_at,deadline_at FROM challenge_phase_attempts WHERE id=$1`, [
      lifecycle.attemptId,
    ]);
    expect(after.rows[0]).toEqual({
      started_at: earlierAt,
      deadline_at: new Date("2026-09-29T12:00:00.000Z"),
    });
    expect(await apply.execute(later)).toMatchObject({ replayed: true });
  });

  it("applies an execution once and rejects changed authoritative evidence", async () => {
    const lifecycle = await seedLifecycle("IDEMPOTENCY");
    const executionId = await seedExecution(
      lifecycle,
      "1000",
      new Date("2026-08-30T12:00:00Z"),
      299_999,
    );
    const apply = metrics();
    expect((await apply.execute(executionId)).classification).toBe("SCALPING");
    const beforeLock = await projectionState(lifecycle.attemptId);
    await testDatabase.client.query(
      `UPDATE trading_accounts
          SET status = 'LOCKED', lock_reason = 'CHALLENGE_ADMIN_REVIEW', version = version + 1
        WHERE id = $1`,
      [lifecycle.tradingAccountId],
    );
    expect((await apply.execute(executionId)).replayed).toBe(true);
    expect(await projectionState(lifecycle.attemptId)).toEqual(beforeLock);
    const daily = await testDatabase.client.query<
      { realized_net_pnl: string; trade_count: string } & Record<string, unknown>
    >(
      "SELECT realized_net_pnl, trade_count FROM challenge_daily_profit WHERE challenge_phase_attempt_id = $1",
      [lifecycle.attemptId],
    );
    expect(daily.rows[0]).toEqual({ realized_net_pnl: "1000.00000000", trade_count: "1" });

    await testDatabase.client.query(
      "UPDATE trade_executions SET net_realized_pnl = '999' WHERE id = $1",
      [executionId],
    );
    await expect(apply.execute(executionId)).rejects.toMatchObject({
      code: "IDEMPOTENCY_CONFLICT",
    });
  });

  it("replays completed metrics during breach processing but rejects a new execution", async () => {
    const lifecycle = await seedLifecycle("BREACH-REPLAY");
    const appliedExecution = await seedExecution(
      lifecycle,
      "1000",
      new Date("2026-08-30T12:00:00Z"),
      299_999,
    );
    const unseenExecution = await seedExecution(
      lifecycle,
      "250",
      new Date("2026-08-30T12:01:00Z"),
      300_000,
    );
    const apply = metrics();
    await apply.execute(appliedExecution);
    const beforeBreach = await projectionState(lifecycle.attemptId);
    await testDatabase.client.query(
      `UPDATE trading_accounts
          SET status = 'BREACH_PROCESSING', lock_reason = 'CHALLENGE_TERMINAL_RISK',
              version = version + 1
        WHERE id = $1`,
      [lifecycle.tradingAccountId],
    );

    expect(await apply.execute(appliedExecution)).toMatchObject({ replayed: true });
    expect(await projectionState(lifecycle.attemptId)).toEqual(beforeBreach);
    await expect(apply.execute(unseenExecution)).rejects.toMatchObject({
      code: "SETTLED_EXECUTION_NOT_ELIGIBLE",
    });
    expect(await projectionState(lifecycle.attemptId)).toEqual(beforeBreach);
  });

  it("recomputes the highest profitable day after a late same-day loss", async () => {
    const lifecycle = await seedLifecycle("LATE-LOSS");
    const apply = metrics();
    const executions = [
      await seedExecution(lifecycle, "1000", new Date("2026-08-30T12:00:00Z"), 300_000),
      await seedExecution(lifecycle, "-700", new Date("2026-08-30T13:00:00Z"), 300_001),
      await seedExecution(lifecycle, "500", new Date("2026-08-31T12:00:00Z"), 299_999),
    ];
    for (const executionId of executions) await apply.execute(executionId);
    const result = await testDatabase.client.query<
      {
        total_net_profit: string;
        highest_profitable_day: string;
        consistency_pct: string;
      } & Record<string, unknown>
    >(
      "SELECT total_net_profit, highest_profitable_day, consistency_pct FROM challenge_profit_aggregates WHERE challenge_phase_attempt_id = $1",
      [lifecycle.attemptId],
    );
    expect(result.rows[0]).toEqual({
      total_net_profit: "800.00000000",
      highest_profitable_day: "500.00000000",
      consistency_pct: "62.50000000",
    });
  });

  it("serializes concurrent settled executions without lost updates", async () => {
    const lifecycle = await seedLifecycle("CONCURRENT");
    const first = await seedExecution(lifecycle, "300", new Date("2026-08-30T12:00:00Z"), 1_000);
    const second = await seedExecution(lifecycle, "200", new Date("2026-08-30T12:01:00Z"), 400_000);
    const apply = metrics();
    await Promise.all([apply.execute(first), apply.execute(second)]);
    expect(await projectionState(lifecycle.attemptId)).toEqual({
      daily_realized_net_pnl: "500.00000000",
      trade_count: "2",
      daily_version: "1",
      total_net_profit: "500.00000000",
      highest_profitable_day: "500.00000000",
      consistency_pct: "100.00000000",
      profit_version: "2",
      scalping_realized_net_profit: "300.00000000",
      scalping_pct: "60.00000000",
      completion_hold: false,
      scalping_version: "2",
      idempotency_count: "2",
    });
  });

  function newsRecorder() {
    const mapping: NewsInstrumentRelevancePort = { isRelevant: () => false };
    return new RecordChallengeNewsViolation(
      new DrizzleChallengeNewsViolationPersistence(testDatabase.client, mapping),
    );
  }

  async function seedNewsEvent(): Promise<string> {
    const eventId = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO economic_events
         (id, provider, provider_event_id, title, currency, impact, scheduled_at, status,
          source_payload_hash, created_at, updated_at)
       VALUES ($1, 'TEST', $2, 'US payrolls', 'USD', 'HIGH', $3, 'SCHEDULED', 'hash', $3, $3)`,
      [eventId, `provider-${eventId}`, new Date("2026-08-30T14:30:00Z")],
    );
    return eventId;
  }

  async function seedActiveAttempt(input: {
    readonly phaseId: string;
    readonly attemptNumber: number;
    readonly label: string;
  }): Promise<{ readonly attemptId: string; readonly tradingAccountId: string }> {
    const attemptId = randomUUID();
    const tradingAccountId = randomUUID();
    const snapshot = { dailyLossPercent: "2", maxDrawdownPercent: "4" };
    const publicAccountId = `D16-${input.label}`;
    await testDatabase.client.query(
      `INSERT INTO trading_accounts
         (id, user_id, public_account_id, purpose, currency, starting_balance, balance,
          equity_snapshot, floating_pnl_snapshot, realized_pnl_snapshot, used_margin_snapshot,
          status, rule_snapshot, rule_snapshot_version, created_at, updated_at, activated_at, version)
       VALUES ($1, $2, $3, 'CHALLENGE', 'USD', '100000', '100000', '100000', '0', '0', '0',
               'ACTIVE', $4::jsonb, 1, $5, $5, $5, 1)`,
      [tradingAccountId, USER_ID, publicAccountId, JSON.stringify(snapshot), STARTED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO challenge_phase_attempts
         (id, challenge_phase_id, attempt_number, trading_account_id, public_account_id,
          base_public_number, started_at, deadline_at, status, created_at, version)
       VALUES ($1, $2, $3, $4, $5, 160001, $6, $7, 'ACTIVE', $6, 1)`,
      [
        attemptId,
        input.phaseId,
        input.attemptNumber,
        tradingAccountId,
        publicAccountId,
        STARTED_AT,
        new Date("2026-09-29T10:00:00Z"),
      ],
    );
    return { attemptId, tradingAccountId };
  }

  it("persists one warning per event and atomically claims NEWS-010 on the second event", async () => {
    const lifecycle = await seedLifecycle("NEWS");
    const economicEventId = await seedNewsEvent();
    const secondEconomicEventId = await seedNewsEvent();
    const recorder = newsRecorder();
    const base = {
      tradingAccountId: lifecycle.tradingAccountId,
      economicEventId,
      actionType: "OPEN_TRADE" as const,
      occurredAt: new Date("2026-08-30T14:30:00Z"),
      instrument: {
        kind: "FOREX" as const,
        symbol: "EURUSD",
        baseCurrency: "EUR",
        quoteCurrency: "USD",
      },
    };
    expect((await recorder.execute({ ...base, logicalActionId: "command-1" })).type).toBe(
      "RECORDED",
    );
    expect(await recorder.execute({ ...base, logicalActionId: "command-1" })).toMatchObject({
      type: "RECORDED",
      replayed: true,
    });
    const sameEvent = await recorder.execute({ ...base, logicalActionId: "command-2" });
    expect(sameEvent).toMatchObject({ violationNumber: 1, disposition: "WARNING", replayed: true });
    const second = await recorder.execute({
      ...base,
      economicEventId: secondEconomicEventId,
      logicalActionId: "command-3",
    });
    expect(second).toMatchObject({ violationNumber: 2, disposition: "BREACH" });

    const result = await testDatabase.client.query<
      {
        status: string;
        warning_count: string;
        event_count: string;
        breach_count: string;
        events: string[];
      } & Record<string, unknown>
    >(
      `SELECT t.status,
              (SELECT COUNT(*)::text FROM risk_warnings WHERE trading_account_id = t.id) AS warning_count,
              (SELECT COUNT(*)::text FROM news_rule_events WHERE trading_account_id = t.id) AS event_count,
              (SELECT COUNT(*)::text FROM risk_breaches WHERE trading_account_id = t.id AND rule_type = 'NEWS-010') AS breach_count,
              ARRAY(SELECT event_type FROM outbox_messages ORDER BY event_type) AS events
         FROM trading_accounts t WHERE t.id = $1`,
      [lifecycle.tradingAccountId],
    );
    expect(result.rows[0]).toEqual({
      status: "BREACH_PROCESSING",
      warning_count: "1",
      event_count: "2",
      breach_count: "1",
      events: ["ChallengeNewsWarningIssued", "RiskBreachClaimed"],
    });
  });

  it("uses the active model strike limit for warning and breach evidence", async () => {
    const lifecycle = await seedLifecycle("NEWS-MUTABLE");
    const modelId = randomUUID();
    const ruleVersionId = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO challenge_models
         (id,model_code,model_number,model_name,challenge_type,status,created_at,updated_at)
       VALUES ($1,'PROP_VENTURAS_ONE_STEP',25,'Prop Venturas One-Step','ONE_STEP','ACTIVE',$2,$2)`,
      [modelId, STARTED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO challenge_model_rule_versions
         (id,model_id,rule_version,status,effective_at,daily_loss_percent,
          overall_loss_percent,consistency_percent,duration_days,journey_minimum_trading_days,
          special_rule_type,ea_bots_allowed,scalping_allowed,swing_allowed,overnight_allowed,
          weekend_allowed,copy_trading_allowed,maximum_open_positions,news_provider,
          news_impact,news_window_minutes,news_strike_limit,created_at)
       VALUES ($1,$2,2,'ACTIVE',$3,2,4,35,NULL,0,'NONE',true,true,true,true,true,false,
               NULL,'FOREX_FACTORY','HIGH',3,3,$3)`,
      [ruleVersionId, modelId, STARTED_AT],
    );
    await testDatabase.client.query(
      `UPDATE challenges SET challenge_model_id=$2,model_rule_version_id=$3 WHERE id=$1`,
      [lifecycle.challengeId, modelId, ruleVersionId],
    );
    const economicEventId = await seedNewsEvent();
    const secondEconomicEventId = await seedNewsEvent();
    const thirdEconomicEventId = await seedNewsEvent();
    const recorder = newsRecorder();
    const base = {
      tradingAccountId: lifecycle.tradingAccountId,
      economicEventId,
      actionType: "OPEN_TRADE" as const,
      occurredAt: new Date("2026-08-30T14:30:00Z"),
      instrument: {
        kind: "FOREX" as const,
        symbol: "EURUSD",
        baseCurrency: "EUR",
        quoteCurrency: "USD",
      },
    };
    expect(await recorder.execute({ ...base, logicalActionId: "third-limit-1" })).toMatchObject({
      violationNumber: 1,
      disposition: "WARNING",
    });
    expect(
      await recorder.execute({
        ...base,
        economicEventId: secondEconomicEventId,
        logicalActionId: "third-limit-2",
      }),
    ).toMatchObject({
      violationNumber: 2,
      disposition: "WARNING",
    });
    expect(
      await recorder.execute({
        ...base,
        economicEventId: thirdEconomicEventId,
        logicalActionId: "third-limit-3",
      }),
    ).toMatchObject({
      violationNumber: 3,
      disposition: "BREACH",
    });
    const result = await testDatabase.client.query<
      { warnings: string; evidence: { strikeLimit: number; ruleSnapshotVersion: number } } & Record<
        string,
        unknown
      >
    >(
      `SELECT (SELECT COUNT(*)::text FROM risk_warnings WHERE trading_account_id=$1) AS warnings,
              evidence FROM risk_breaches WHERE trading_account_id=$1`,
      [lifecycle.tradingAccountId],
    );
    expect(result.rows[0]).toMatchObject({
      warnings: "2",
      evidence: { strikeLimit: 3, ruleSnapshotVersion: 2 },
    });
  });

  it("coalesces two concurrent logical actions for one event into one warning", async () => {
    const lifecycle = await seedLifecycle("NEWS-RACE");
    const economicEventId = await seedNewsEvent();
    const recorder = newsRecorder();
    const base = {
      tradingAccountId: lifecycle.tradingAccountId,
      economicEventId,
      actionType: "MANUAL_CLOSE" as const,
      occurredAt: new Date("2026-08-30T14:30:00Z"),
      instrument: {
        kind: "FOREX" as const,
        symbol: "USDJPY",
        baseCurrency: "USD",
        quoteCurrency: "JPY",
      },
    };
    const results = await Promise.all([
      recorder.execute({ ...base, logicalActionId: "close-1" }),
      recorder.execute({ ...base, logicalActionId: "close-2" }),
    ]);
    expect(
      results.map((result) => (result.type === "RECORDED" ? result.violationNumber : 0)).sort(),
    ).toEqual([1, 1]);

    const state = await testDatabase.client.query<
      {
        account_status: string;
        attempt_status: string;
        phase_status: string;
        challenge_status: string;
        event_count: string;
        warning_event_count: string;
        breach_event_count: string;
        warning_count: string;
        breach_count: string;
        warning_outbox_count: string;
        breach_outbox_count: string;
      } & Record<string, unknown>
    >(
      `SELECT t.status AS account_status, a.status AS attempt_status,
              p.status AS phase_status, c.status AS challenge_status,
              (SELECT COUNT(*)::text FROM news_rule_events WHERE trading_account_id = t.id) AS event_count,
              (SELECT COUNT(*)::text FROM news_rule_events
                WHERE trading_account_id = t.id AND violation_number = 1
                  AND disposition = 'WARNING') AS warning_event_count,
              (SELECT COUNT(*)::text FROM news_rule_events
                WHERE trading_account_id = t.id AND violation_number = 2
                  AND disposition = 'BREACH') AS breach_event_count,
              (SELECT COUNT(*)::text FROM risk_warnings WHERE trading_account_id = t.id) AS warning_count,
              (SELECT COUNT(*)::text FROM risk_breaches WHERE trading_account_id = t.id) AS breach_count,
              (SELECT COUNT(*)::text FROM outbox_messages
                WHERE event_type = 'ChallengeNewsWarningIssued') AS warning_outbox_count,
              (SELECT COUNT(*)::text FROM outbox_messages
                WHERE event_type = 'RiskBreachClaimed') AS breach_outbox_count
         FROM trading_accounts t
         JOIN challenge_phase_attempts a ON a.trading_account_id = t.id
         JOIN challenge_phases p ON p.id = a.challenge_phase_id
         JOIN challenges c ON c.id = p.challenge_id
        WHERE t.id = $1`,
      [lifecycle.tradingAccountId],
    );
    expect(state.rows[0]).toEqual({
      account_status: "ACTIVE",
      attempt_status: "ACTIVE",
      phase_status: "ACTIVE",
      challenge_status: "ACTIVE",
      event_count: "1",
      warning_event_count: "1",
      breach_event_count: "0",
      warning_count: "1",
      breach_count: "0",
      warning_outbox_count: "1",
      breach_outbox_count: "0",
    });
  });

  it("rolls back the second news violation when the terminal claim fails", async () => {
    const lifecycle = await seedLifecycle("NEWS-ROLLBACK");
    const economicEventId = await seedNewsEvent();
    const secondEconomicEventId = await seedNewsEvent();
    const recorder = newsRecorder();
    const base = {
      tradingAccountId: lifecycle.tradingAccountId,
      economicEventId,
      actionType: "OPEN_TRADE" as const,
      occurredAt: new Date("2026-08-30T14:30:00Z"),
      instrument: {
        kind: "FOREX" as const,
        symbol: "EURUSD",
        baseCurrency: "EUR",
        quoteCurrency: "USD",
      },
    };
    await recorder.execute({ ...base, logicalActionId: "warning" });
    await testDatabase.client.query(
      `CREATE FUNCTION reject_test_risk_breach() RETURNS trigger
         LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'forced risk breach failure'; END $$`,
      [],
    );
    await testDatabase.client.query(
      `CREATE TRIGGER reject_test_risk_breach
         BEFORE INSERT ON risk_breaches
         FOR EACH ROW EXECUTE FUNCTION reject_test_risk_breach()`,
      [],
    );
    try {
      await expect(
        recorder.execute({
          ...base,
          economicEventId: secondEconomicEventId,
          logicalActionId: "breach",
        }),
      ).rejects.toThrow("forced risk breach failure");
    } finally {
      await testDatabase.client.query("DROP TRIGGER reject_test_risk_breach ON risk_breaches", []);
      await testDatabase.client.query("DROP FUNCTION reject_test_risk_breach()", []);
    }

    const state = await testDatabase.client.query<
      {
        account_status: string;
        event_count: string;
        breach_count: string;
        breach_outbox_count: string;
      } & Record<string, unknown>
    >(
      `SELECT status AS account_status,
              (SELECT COUNT(*)::text FROM news_rule_events WHERE trading_account_id = $1) AS event_count,
              (SELECT COUNT(*)::text FROM risk_breaches WHERE trading_account_id = $1) AS breach_count,
              (SELECT COUNT(*)::text FROM outbox_messages
                WHERE event_type = 'RiskBreachClaimed') AS breach_outbox_count
         FROM trading_accounts WHERE id = $1`,
      [lifecycle.tradingAccountId],
    );
    expect(state.rows[0]).toEqual({
      account_status: "ACTIVE",
      event_count: "1",
      breach_count: "0",
      breach_outbox_count: "0",
    });
  });

  it("rejects non-canonical NEWS-010 evidence at the shared terminal primitive", async () => {
    const lifecycle = await seedLifecycle("NEWS-EVIDENCE");
    const invalidEvidence: ChallengeNewsBreachEvidence = {
      causeType: "NEWS_RULE",
      triggeredRuleIds: ["NEWS-010"],
      economicEventId: randomUUID(),
      impact: "HIGH",
      scheduledAt: "2026-08-30T14:30:00.000Z",
      windowStart: "2026-08-30T14:25:00.000Z",
      windowEnd: "2026-08-30T14:35:00.000Z",
      actionType: "MODIFY_PENDING" as ChallengeNewsBreachEvidence["actionType"],
      logicalActionId: "invalid-action",
      eventKey: "invalid-event-key",
      occurredAt: "2026-08-30T14:30:00.000Z",
      violationNumber: 2,
      strikeLimit: 2,
      ruleSnapshotVersion: 1,
    };
    await expect(
      withTransaction(testDatabase.client.pool, (transaction) =>
        claimChallengeTerminalBreachInTransaction(transaction, {
          kind: "NEWS_RULE",
          riskBreachId: randomUUID(),
          tradingAccountId: lifecycle.tradingAccountId,
          lifecycleVersion: 1n,
          evidence: invalidEvidence,
          observedBalance: "100000",
          observedEquity: "100000",
          detectedAt: new Date("2026-08-30T14:30:00.000Z"),
        }),
      ),
    ).rejects.toMatchObject({ code: "CHALLENGE_BREACH_EVIDENCE_INVALID" });
    const breaches = await testDatabase.client.query<{ count: string } & Record<string, unknown>>(
      "SELECT COUNT(*)::text AS count FROM risk_breaches WHERE trading_account_id = $1",
      [lifecycle.tradingAccountId],
    );
    expect(breaches.rows[0]?.count).toBe("0");
  });

  it("starts a reset account with no active news warnings while retaining failed history", async () => {
    const lifecycle = await seedLifecycle("NEWS-RESET");
    const economicEventId = await seedNewsEvent();
    await newsRecorder().execute({
      tradingAccountId: lifecycle.tradingAccountId,
      economicEventId,
      actionType: "OPEN_TRADE",
      logicalActionId: "old-warning",
      occurredAt: new Date("2026-08-30T14:30:00Z"),
      instrument: {
        kind: "FOREX",
        symbol: "EURUSD",
        baseCurrency: "EUR",
        quoteCurrency: "USD",
      },
    });
    await testDatabase.client.query(
      "UPDATE challenge_phase_attempts SET status = 'FAILED' WHERE id = $1",
      [lifecycle.attemptId],
    );
    await testDatabase.client.query("UPDATE trading_accounts SET status = 'FAILED' WHERE id = $1", [
      lifecycle.tradingAccountId,
    ]);
    const reset = await seedActiveAttempt({
      phaseId: lifecycle.phaseId,
      attemptNumber: 2,
      label: "NEWS-RESET-R1",
    });
    const counts = await testDatabase.client.query<
      { active_warnings: string; historical_events: string; historical_warnings: string } & Record<
        string,
        unknown
      >
    >(
      `SELECT
         (SELECT COUNT(*)::text FROM risk_warnings WHERE trading_account_id = $1) AS active_warnings,
         (SELECT COUNT(*)::text FROM news_rule_events WHERE trading_account_id = $2) AS historical_events,
         (SELECT COUNT(*)::text FROM risk_warnings WHERE trading_account_id = $2) AS historical_warnings`,
      [reset.tradingAccountId, lifecycle.tradingAccountId],
    );
    expect(counts.rows[0]).toEqual({
      active_warnings: "0",
      historical_events: "1",
      historical_warnings: "1",
    });
  });
});
