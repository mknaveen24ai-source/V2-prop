import { seedVerifiedCalendarFixture } from "@propfirm/database/test-utils";
import {
  promoteWeeklyTradingFixtureToFunded,
  seedWeeklyTradingFixture,
} from "@propfirm/database/test-utils";
import { setDatabaseRiskClock } from "@propfirm/database/test-utils";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createDatabaseClient } from "@propfirm/database";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { createLaunchSymbolRegistry, MockMarketDataProvider } from "@propfirm/providers";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { OrderStatus } from "../domain/index.js";
import type { PersistOpeningExecutionInput } from "../application/index.js";
import { PostgresExecutionPersistence } from "./postgres-execution-persistence.js";
import { PostgresOrderPersistence } from "./postgres-order-persistence.js";
import {
  PostgresEngineHydrationRepository,
  PostgresSingleEngineOwnership,
} from "../../runtime/infrastructure/index.js";
import { EngineRuntime } from "../../runtime/application/index.js";
import { MarketExecutionService } from "../application/execution-service.js";
import { ExecutionRecoveryService } from "../application/execution-recovery-service.js";
import { InternalExecutionPolicy } from "../application/internal-execution-policy.js";
import { PendingTriggerService } from "../application/pending-trigger-service.js";
import { AcceptedTickPipeline, EngineMarketData, QuoteStore } from "../../market-data/index.js";
import {
  ApplyChallengeDailyRollover,
  ClaimChallengeTerminalBreach,
  LiveRiskService,
} from "../../risk/application/index.js";
import {
  ConfiguredBrokerCalendar,
  DrizzleChallengeRiskPersistence,
} from "../../risk/infrastructure/index.js";
import {
  EngineRealtimeSnapshotSource,
  TraderRealtimeBroadcaster,
  type TraderRealtimeSocket,
} from "../../realtime/application/index.js";
import type { TraderRealtimeServerFrame } from "../../realtime/domain/index.js";

const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);
const NOW = new Date("2026-09-07T12:00:00.000Z");

describe("opening execution persistence against PostgreSQL", () => {
  let testDatabase: IsolatedTestDatabase;
  let accountId: string;
  let secondAccountId: string;
  let persistence: PostgresExecutionPersistence;

  beforeAll(async () => {
    const config = loadDatabaseToolingConfig();
    testDatabase = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(config),
      migrationsFolder,
    });
  }, 30_000);

  beforeEach(async () => {
    await resetDatabaseTables(testDatabase);
    await setDatabaseRiskClock(testDatabase, NOW);
    const userId = randomUUID();
    accountId = randomUUID();
    secondAccountId = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO users
         (id, display_number, email_normalized, email_original, status, created_at, updated_at)
       VALUES ($1, 320003, 'execution@example.test', 'execution@example.test', 'ACTIVE', $2, $2)`,
      [userId, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO trading_accounts
         (id, user_id, public_account_id, purpose, currency, starting_balance, balance,
          equity_snapshot, floating_pnl_snapshot, realized_pnl_snapshot, used_margin_snapshot,
          status, rule_snapshot, rule_snapshot_version, created_at, updated_at, activated_at, version)
       VALUES
         ($1, $3, 'PF-D32-ONE', 'CHALLENGE', 'USD', '100000', '100000', '100000', '0', '0',
          '0', 'ACTIVE', '{"dailyLossPercent":"5"}'::jsonb, 7, $4, $4, $4, 0),
         ($2, $3, 'PF-D32-TWO', 'CHALLENGE', 'USD', '100000', '100000', '100000', '0', '0',
          '0', 'ACTIVE', '{"dailyLossPercent":"5"}'::jsonb, 8, $4, $4, $4, 0)`,
      [accountId, secondAccountId, userId, NOW],
    );
    await seedWeeklyTradingFixture(testDatabase, accountId, NOW);
    await seedWeeklyTradingFixture(testDatabase, secondAccountId, NOW);
    persistence = new PostgresExecutionPersistence(testDatabase.client);
  });

  afterAll(async () => {
    if (testDatabase !== undefined) {
      await testDatabase.close();
      await testDatabase.destroy();
    }
  }, 30_000);

  async function insertOrder(
    overrides: Partial<{
      id: string;
      accountId: string;
      type: "MARKET" | "LIMIT" | "STOP";
      side: "BUY" | "SELL";
      symbol: string;
      status: OrderStatus;
    }> = {},
  ) {
    const id = overrides.id ?? randomUUID();
    const type = overrides.type ?? "MARKET";
    await testDatabase.client.query(
      `INSERT INTO orders
         (id, trading_account_id, client_command_id, order_type, side, symbol, requested_volume,
          requested_price, stop_loss, take_profit, status, created_at, version)
       VALUES ($1, $2, $3, $4, $5, $6, '2.5', $7, '19000', '22000', $8, $9, 0)`,
      [
        id,
        overrides.accountId ?? accountId,
        randomUUID(),
        type,
        overrides.side ?? "BUY",
        overrides.symbol ?? "NAS100",
        type === "MARKET" ? null : "20000",
        overrides.status ?? (type === "MARKET" ? "ACCEPTED" : "PENDING"),
        NOW,
      ],
    );
    return id;
  }

  it("rejects execution priced against a balance from before a capital debit, then fills once after revalidation", async () => {
    const orderId = await insertOrder();
    const stale = execution(orderId, { expectedBalance: "100300" });
    await expect(persistence.persistOpeningExecution(stale)).rejects.toThrow(
      "Account balance changed",
    );
    expect(
      (await testDatabase.client.query("SELECT status FROM orders WHERE id=$1", [orderId])).rows,
    ).toEqual([{ status: "ACCEPTED" }]);
    expect(
      (
        await testDatabase.client.query("SELECT id FROM trade_executions WHERE order_id=$1", [
          orderId,
        ])
      ).rowCount,
    ).toBe(0);
    const refreshed = { ...stale, expectedBalance: "100000" };
    expect(await persistence.persistOpeningExecution(refreshed)).toMatchObject({
      outcome: "FILLED",
    });
    // Historical execution replay remains valid even if the caller's old balance differs.
    expect(await persistence.persistOpeningExecution(stale)).toMatchObject({
      outcome: "ALREADY_FILLED",
    });
    expect(
      (
        await testDatabase.client.query("SELECT id FROM trade_executions WHERE order_id=$1", [
          orderId,
        ])
      ).rowCount,
    ).toBe(1);
  });

  function execution(
    orderId: string,
    overrides: Partial<PersistOpeningExecutionInput> = {},
  ): PersistOpeningExecutionInput {
    return {
      orderId,
      accountId,
      expectedOrderStatus: "ACCEPTED",
      executionId: randomUUID(),
      positionId: randomUUID(),
      rawProviderBid: "20000",
      rawProviderAsk: "20000.2",
      effectiveBid: "19999.95",
      effectiveAsk: "20000.25",
      spreadMarkupPoints: "0.1",
      slippageCategory: "MARKET",
      slippagePoints: "0.05",
      baseExecutionPrice: "20000.25",
      executionPrice: "20000.3",
      commission: "2.5",
      swap: "0",
      provider: "mock-provider",
      providerTimestamp: NOW,
      executedAt: NOW,
      requiredMargin: "1000",
      policy: { maxOpenPositions: 10, hedgingRestricted: true },
      ...overrides,
    };
  }

  async function insertPosition(
    side: "BUY" | "SELL",
    symbol = "NAS100",
    status: "OPEN" | "CLOSING" | "CLOSED" = "OPEN",
  ) {
    await testDatabase.client.query(
      `INSERT INTO positions
         (id, trading_account_id, symbol, side, initial_volume, open_volume, entry_price,
          opened_at, status, version, closed_at)
       VALUES ($1, $2, $3, $4, '1', CASE WHEN $6 = 'CLOSED' THEN 0 ELSE 1 END,
               '20000', $5, $6, 0, CASE WHEN $6 = 'CLOSED' THEN $5::timestamptz ELSE NULL END)`,
      [randomUUID(), accountId, symbol, side, NOW, status],
    );
  }

  async function durableCounts() {
    const result = await testDatabase.client.query<{
      positions: string;
      executions: string;
    }>(
      `SELECT (SELECT COUNT(*) FROM positions)::text AS positions,
              (SELECT COUNT(*) FROM trade_executions)::text AS executions`,
      [],
    );
    return result.rows[0];
  }

  async function expectOrderState(id: string, status: OrderStatus, version: string) {
    const result = await testDatabase.client.query(
      `SELECT status, version FROM orders WHERE id = $1`,
      [id],
    );
    expect(result.rows[0]).toEqual({ status, version });
  }

  async function waitForBlockedFills(count: number, table = "trading_accounts") {
    await expect
      .poll(
        async () => {
          const result = await testDatabase.client.query<{ count: string }>(
            `SELECT count(*)::text AS count FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'
            AND query LIKE $1`,
            [`%FROM ${table}%FOR UPDATE%`],
          );
          return Number(result.rows[0]?.count);
        },
        { timeout: 3000, interval: 10 },
      )
      .toBe(count);
  }

  async function contend(
    inputs: readonly PersistOpeningExecutionInput[],
    beforeRelease?: () => Promise<void>,
    target = persistence,
  ) {
    const blocker = await testDatabase.client.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM trading_accounts WHERE id = $1 FOR UPDATE", [accountId]);
    // All calls reach the locked account before release; no timing-based race assumption.
    const results = Promise.allSettled(
      inputs.map((input) => target.persistOpeningExecution(input)),
    );
    try {
      await waitForBlockedFills(inputs.length);
      await beforeRelease?.();
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await results;
    }
    return (await results).map((result) => {
      if (result.status === "rejected") throw result.reason;
      return result.value;
    });
  }

  function independentDatabase(options?: string) {
    const url = new URL(loadDatabaseToolingConfig().databaseUrl);
    url.pathname = `/${testDatabase.databaseName}`;
    return createDatabaseClient({ databaseUrl: url.toString(), pool: { max: 4, options } });
  }

  async function recoveryRuntime(loseResponse = false) {
    await testDatabase.client.query(
      `INSERT INTO daily_risk_states (id, trading_account_id, broker_trading_day, reference_balance, reference_equity, daily_reference, daily_floor, reference_source, captured_at, rule_snapshot_version)
       SELECT gen_random_uuid(), id, '2026-09-07', '100000', '100000', '100000', '95000', 'STARTING_BALANCE', $1, rule_snapshot_version FROM trading_accounts`,
      [NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO drawdown_states (trading_account_id, drawdown_type, highest_balance, reference_balance, current_floor, rule_percent, updated_at, version)
       SELECT id, 'TRAILING_BALANCE', '100000', NULL, '90000', '10', $1, 0 FROM trading_accounts`,
      [NOW],
    );
    const runtime = new EngineRuntime(
      `execution-repair-${randomUUID()}`,
      new PostgresEngineHydrationRepository(testDatabase.client),
      new PostgresSingleEngineOwnership(testDatabase.client),
      {
        start: () => Promise.resolve(),
        updateRequiredSymbols: () => undefined,
        isReady: () => true,
        reconcile: () => true,
        onStateChange: () => () => undefined,
        stopAccepting: () => undefined,
        stop: () => Promise.resolve(),
      },

      { now: () => new Date(NOW) },
    );
    let lost = false;
    const marketData = {
      requireTradableQuote: (symbol: string) => ({
        symbol,
        bid: "19999",
        ask: "20000",
        providerId: "canonical",
        providerTimestamp: NOW.toISOString(),
      }),
    };
    const service = new MarketExecutionService({
      runtime,
      persistence: {
        persistOpeningExecution: async (input) => {
          const result = await persistence.persistOpeningExecution(input);
          if (loseResponse && !lost && result.outcome === "FILLED") {
            lost = true;
            throw new Error("Commit response lost before hot mutation");
          }
          return result;
        },
      },
      marketData,
      policy: new InternalExecutionPolicy(marketData, {
        spreadMarkupPoints: "0",
        adverseSlippagePoints: "0",
        commission: "0",
      }),
      clock: { now: () => new Date(NOW) },
      createId: randomUUID,
    });
    const recovery = new ExecutionRecoveryService({ runtime, executionService: service });
    return { runtime, recovery, service };
  }

  it.each(["LIMIT", "STOP"] as const)(
    "hydrates and recovers durable TRIGGERED %s after restart exactly once",
    async (type) => {
      const orderId = await insertOrder({ type });
      await new PostgresOrderPersistence(testDatabase.client).triggerPending({
        accountId,
        orderId,
        expectedVersion: 0n,
        expectedAccountVersion: 0n,
        triggeredAt: NOW,
      });
      const test = await recoveryRuntime();
      try {
        await expect(test.runtime.start()).resolves.toMatchObject({ phase: "READY" });
        expect(test.runtime.hotState?.getTriggeredOrder(orderId)).toMatchObject({
          orderType: type,
          version: 1n,
        });
        await expect(test.recovery.recover()).resolves.toEqual({
          attempted: 1,
          completed: 1,
          retryable: 0,
        });
        await test.recovery.recover();
        expect(await durableCounts()).toEqual({ positions: "1", executions: "1" });
        await expectOrderState(orderId, "FILLED", "2");
        expect(test.runtime.hotState?.getTriggeredOrder(orderId)).toBeUndefined();
        expect(test.runtime.hotState?.positionCount).toBe(1);
        const evidence = await testDatabase.client.query(
          "SELECT required_margin FROM trade_executions WHERE order_id = $1",
          [orderId],
        );
        expect(evidence.rows[0]?.["required_margin"]).toBe("5000.00000000");
      } finally {
        await test.runtime.stop();
      }
    },
  );

  it("carries one pending LIMIT through PostgreSQL execution, hot risk, realtime, replay, and restart", async () => {
    // Both purchased snapshots are seeded at account creation. Retain the
    // foreign account's own version rather than rewriting its creation proof.
    await testDatabase.client.query(
      `INSERT INTO daily_risk_states
         (id, trading_account_id, broker_trading_day, reference_balance, reference_equity,
          daily_reference, daily_floor, reference_source, captured_at, rule_snapshot_version)
       SELECT gen_random_uuid(), id, '2026-09-07', '100000', '100000', '100000', '95000',
              'STARTING_BALANCE', $1, rule_snapshot_version
         FROM trading_accounts`,
      [NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO drawdown_states
         (trading_account_id, drawdown_type, highest_balance, reference_balance, current_floor,
          rule_percent, updated_at, version)
       SELECT id, 'TRAILING_BALANCE', '100000', NULL, '90000', '10', $1, 0
         FROM trading_accounts`,
      [NOW],
    );
    const orderId = await insertOrder({ type: "LIMIT", symbol: "EURUSD" });
    await testDatabase.client.query(
      `UPDATE orders
          SET requested_volume = '1', requested_price = '1.0001', stop_loss = NULL,
              take_profit = NULL
        WHERE id = $1`,
      [orderId],
    );

    const clock = { now: () => new Date(NOW) };
    const provider = new MockMarketDataProvider();
    const registry = createLaunchSymbolRegistry();
    const acceptedTicks: { current?: AcceptedTickPipeline } = {};
    const marketData = new EngineMarketData({
      provider,
      registry,
      configuredCanonicalSymbols: registry.entries.map((entry) => entry.canonicalSymbol),
      quoteStore: new QuoteStore({
        canonicalSymbols: registry.entries.map((entry) => entry.canonicalSymbol),
        staleAfterMillisecondsBySymbol: Object.fromEntries(
          registry.entries.map((entry) => [entry.canonicalSymbol, 30_000]),
        ),
        futureToleranceMilliseconds: 5_000,
        maximumSpreadBasisPoints: "100",
        maximumJumpBasisPoints: "1000",
      }),
      clock,
      initialRetryMilliseconds: 1_000,
      maximumRetryMilliseconds: 30_000,
      onAcceptedTick: (quote, capability) => {
        if (acceptedTicks.current === undefined)
          throw new Error("Accepted-tick pipeline is unavailable");
        return acceptedTicks.current.onAcceptedTick(quote, capability);
      },
    });
    const runtime = new EngineRuntime(
      `day35-unified-${randomUUID()}`,
      new PostgresEngineHydrationRepository(testDatabase.client),
      new PostgresSingleEngineOwnership(testDatabase.client),
      marketData,

      { now: () => new Date(NOW) },
    );
    const executionService = new MarketExecutionService({
      runtime,
      persistence: new PostgresExecutionPersistence(testDatabase.client),
      marketData,
      policy: new InternalExecutionPolicy(marketData, {
        spreadMarkupPoints: "0",
        adverseSlippagePoints: "0",
        commission: "0",
      }),
      clock,
      createId: randomUUID,
    });
    const executionRecovery = new ExecutionRecoveryService({ runtime, executionService });
    const pendingTriggers = new PendingTriggerService({
      runtime,
      persistence: new PostgresOrderPersistence(testDatabase.client),
      clock,
    });
    const riskPersistence = new DrizzleChallengeRiskPersistence(testDatabase.client);
    const liveRisk = new LiveRiskService({
      runtime,
      marketData,
      brokerCalendar: new ConfiguredBrokerCalendar("UTC"),
      dailyRollover: new ApplyChallengeDailyRollover(riskPersistence),
      breachClaim: new ClaimChallengeTerminalBreach(riskPersistence),
      clock,
      createId: randomUUID,
    });
    const realtimeFrames: string[] = [];
    const socket: TraderRealtimeSocket = {
      readyState: 1,
      bufferedAmount: 0,
      send(data, callback): void {
        realtimeFrames.push(data);
        callback?.();
      },
      close: () => undefined,
      terminate: () => undefined,
    };
    const realtime = new TraderRealtimeBroadcaster(
      new EngineRealtimeSnapshotSource(runtime, marketData),
      {
        maximumBufferedBytes: 65_536,
        maximumCriticalQueueBytes: 65_536,
        maximumCriticalFrames: 8,
        maximumLossyFrames: 4,
      },
    );
    acceptedTicks.current = new AcceptedTickPipeline({
      pendingTriggers,
      executionRecovery,
      liveRisk,
      realtime,
    });
    const emit = async (bid: string, ask: string): Promise<void> => {
      await provider.emitTick({
        symbol: "EURUSD",
        rawSymbol: "EURUSD",
        bid,
        ask,
        providerTimestamp: NOW.toISOString(),
        receivedTimestamp: NOW.toISOString(),
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
    };
    let durablePositionId: string | undefined;

    executionRecovery.start();
    try {
      // Shared authority is ready before quotes; the LIMIT waits for its own genuine quote.
      await expect(runtime.start()).resolves.toMatchObject({ phase: "READY", ready: true });
      await emit("1.0002", "1.0003");
      await expect.poll(() => runtime.status().ready).toBe(true);
      expect(runtime.hotState?.getPendingOrder(orderId)).toMatchObject({
        orderType: "LIMIT",
        requestedPrice: "1.00010000",
      });

      realtime.registerClient("day35-client", socket, [accountId]);
      await emit("1", "1.0001");

      const durableOrder = await testDatabase.client.query<{
        status: string;
        version: string;
        triggered_at: Date | null;
        filled_at: Date | null;
      }>("SELECT status, version, triggered_at, filled_at FROM orders WHERE id = $1", [orderId]);
      expect(durableOrder.rows).toEqual([
        { status: "FILLED", version: "2", triggered_at: NOW, filled_at: NOW },
      ]);
      const durableFill = await testDatabase.client.query<{
        position_id: string;
        entry_price: string;
        open_volume: string;
        required_margin: string;
        execution_price: string;
      }>(
        `SELECT p.id AS position_id, p.entry_price, p.open_volume,
                e.required_margin, e.execution_price
           FROM positions p
           JOIN trade_executions e ON e.position_id = p.id
          WHERE p.trading_account_id = $1 AND e.order_id = $2`,
        [accountId, orderId],
      );
      expect(durableFill.rows).toEqual([
        {
          position_id: durableFill.rows[0]?.position_id,
          entry_price: "1.00010000",
          open_volume: "1.00000000",
          required_margin: "3333.33333334",
          execution_price: "1.00010000",
        },
      ]);
      durablePositionId = durableFill.rows[0]?.position_id;
      expect(durablePositionId).toBeDefined();
      expect(await durableCounts()).toEqual({ positions: "1", executions: "1" });

      const liveAccount = runtime.hotState?.requireAccount(accountId);
      expect(liveAccount?.positions).toEqual([
        expect.objectContaining({
          id: durablePositionId,
          entryPrice: "1.00010000",
          openVolume: "1.00000000",
          requiredMargin: "3333.33333334",
          status: "OPEN",
        }),
      ]);
      expect(liveAccount).toMatchObject({
        floatingPnlSnapshot: "-10",
        equitySnapshot: "99990",
        usedMarginSnapshot: "3333.33333334",
        freeMarginSnapshot: "96656.66666666",
        riskAvailability: "AVAILABLE",
        riskAsOf: NOW.toISOString(),
      });
      const emittedFrames = realtimeFrames.map(
        (frame) => JSON.parse(frame) as unknown as TraderRealtimeServerFrame,
      );
      expect(emittedFrames).toHaveLength(1);
      expect(emittedFrames[0]).toMatchObject({
        type: "ACCOUNT_RISK",
        account: {
          publicAccountId: "PF-D32-ONE",
          status: "ACTIVE",
          riskAvailability: "AVAILABLE",
          riskAsOf: NOW.toISOString(),
          floatingPnl: "-10",
          equity: "99990",
          usedMargin: "3333.33333334",
          freeMargin: "96656.66666666",
        },
      });

      await emit("0.9999", "1");
      expect(await durableCounts()).toEqual({ positions: "1", executions: "1" });
      await expectOrderState(orderId, "FILLED", "2");
      expect(runtime.hotState?.requireAccount(accountId).positions).toHaveLength(1);
    } finally {
      realtime.removeClient("day35-client");
      executionRecovery.stop();
      await runtime.stop();
    }

    const restartedRuntime = new EngineRuntime(
      `day35-restart-${randomUUID()}`,
      new PostgresEngineHydrationRepository(testDatabase.client),
      new PostgresSingleEngineOwnership(testDatabase.client),
      {
        start: () => Promise.resolve(),
        updateRequiredSymbols: () => undefined,
        isReady: () => true,
        reconcile: () => true,
        onStateChange: () => () => undefined,
        stopAccepting: () => undefined,
        stop: () => Promise.resolve(),
      },

      { now: () => new Date(NOW) },
    );
    try {
      await expect(restartedRuntime.start()).resolves.toMatchObject({
        phase: "READY",
        ready: true,
      });
      expect(restartedRuntime.hotState?.requireAccount(accountId).positions).toEqual([
        expect.objectContaining({
          id: durablePositionId,
          requiredMargin: "3333.33333334",
          status: "OPEN",
        }),
      ]);
      expect(restartedRuntime.hotState?.outstandingAcceptedOrders()).toHaveLength(0);
      expect(restartedRuntime.hotState?.outstandingTriggeredOrders()).toHaveLength(0);
      expect(await durableCounts()).toEqual({ positions: "1", executions: "1" });
    } finally {
      await restartedRuntime.stop();
    }
  });

  it.each(["MARKET", "STOP"] as const)(
    "repairs hot state on %s unknown-commit retry without another process restart",
    async (type) => {
      const orderId = await insertOrder({ type });
      if (type === "STOP")
        await new PostgresOrderPersistence(testDatabase.client).triggerPending({
          accountId,
          orderId,
          expectedVersion: 0n,
          expectedAccountVersion: 0n,
          triggeredAt: NOW,
        });
      const test = await recoveryRuntime(true);
      try {
        await test.runtime.start();
        await expect(test.recovery.recover()).resolves.toMatchObject({
          completed: 0,
          retryable: 1,
        });
        expect(test.runtime.hotState?.positionCount).toBe(0);
        const evidence = await testDatabase.client.query(
          "SELECT position_id FROM trade_executions WHERE order_id = $1",
          [orderId],
        );
        await expect(test.recovery.recover()).resolves.toMatchObject({
          completed: 1,
          retryable: 0,
        });
        expect(test.runtime.hotState?.requireAccount(accountId).positions[0]?.id).toBe(
          evidence.rows[0]?.["position_id"],
        );
        expect(test.runtime.hotState?.outstandingAcceptedOrders()).toHaveLength(0);
        expect(test.runtime.hotState?.outstandingTriggeredOrders()).toHaveLength(0);
        expect(await durableCounts()).toEqual({ positions: "1", executions: "1" });
      } finally {
        await test.runtime.stop();
      }
    },
  );

  it("serializes duplicate TRIGGERED fills and a racing trigger replay", async () => {
    const orderId = await insertOrder({ type: "STOP" });
    const trigger = new PostgresOrderPersistence(testDatabase.client);
    await trigger.triggerPending({
      accountId,
      orderId,
      expectedVersion: 0n,
      expectedAccountVersion: 0n,
      triggeredAt: NOW,
    });
    const results = await Promise.all([
      persistence.persistOpeningExecution(execution(orderId, { expectedOrderStatus: "TRIGGERED" })),
      persistence.persistOpeningExecution(execution(orderId, { expectedOrderStatus: "TRIGGERED" })),
      trigger.triggerPending({
        accountId,
        orderId,
        expectedVersion: 0n,
        expectedAccountVersion: 0n,
        triggeredAt: NOW,
      }),
    ]);
    expect(
      results
        .slice(0, 2)
        .map((result) => result.outcome)
        .sort(),
    ).toEqual(["ALREADY_FILLED", "FILLED"]);
    expect(["ALREADY_TRIGGERED", "NOT_PENDING"]).toContain(results[2]?.outcome);
    expect(await durableCounts()).toEqual({ positions: "1", executions: "1" });
    await expectOrderState(orderId, "FILLED", "2");
  });

  it("atomically fills an ACCEPTED MARKET order with one OPEN position and execution evidence", async () => {
    const orderId = await insertOrder();
    const input = execution(orderId);
    const result = await persistence.persistOpeningExecution(input);
    expect(result).toMatchObject({
      outcome: "FILLED",
      order: { id: orderId, status: "FILLED", version: 1n, filledAt: NOW },
      position: {
        id: input.positionId,
        initialVolume: "2.50000000",
        openVolume: "2.50000000",
        entryPrice: "20000.30000000",
        stopLoss: "19000.00000000",
        takeProfit: "22000.00000000",
        status: "OPEN",
      },
    });
    const evidence = await testDatabase.client.query<{
      execution_type: string;
      order_id: string;
      position_id: string;
      raw_provider_bid: string;
      effective_ask: string;
      spread_markup_points: string;
      slippage_category: string;
      slippage_points: string;
      base_execution_price: string;
      execution_price: string;
      commission: string;
      swap: string;
      provider: string;
      provider_timestamp: Date;
      rule_snapshot_version: number;
      required_margin: string;
      gross_realized_pnl: string | null;
      net_realized_pnl: string | null;
    }>(`SELECT * FROM trade_executions WHERE order_id = $1`, [orderId]);
    expect(evidence.rows[0]).toMatchObject({
      execution_type: "OPEN",
      order_id: orderId,
      position_id: input.positionId,
      id: input.executionId,
      trading_account_id: accountId,
      symbol: "NAS100",
      side: "BUY",
      volume: "2.50000000",
      raw_provider_bid: "20000.00000000",
      raw_provider_ask: "20000.20000000",
      effective_bid: "19999.95000000",
      effective_ask: "20000.25000000",
      spread_markup_points: "0.10000000",
      slippage_category: "MARKET",
      slippage_points: "0.05000000",
      base_execution_price: "20000.25000000",
      execution_price: "20000.30000000",
      commission: "2.50000000",
      swap: "0.00000000",
      provider: "mock-provider",
      provider_timestamp: NOW,
      executed_at: NOW,
      created_at: NOW,
      rule_snapshot_version: 7,
      required_margin: "1000.00000000",
      gross_realized_pnl: null,
      net_realized_pnl: null,
    });
    expect(evidence.rows).toHaveLength(1);
    if (result.outcome !== "FILLED") throw new Error("Expected a fill");
    const storedOrder = await testDatabase.client.query<
      Record<string, unknown> & { version: string }
    >(`SELECT * FROM orders WHERE id = $1`, [orderId]);
    const storedPosition = await testDatabase.client.query<
      Record<string, unknown> & { version: string }
    >(`SELECT * FROM positions WHERE id = $1`, [input.positionId]);
    const order = storedOrder.rows[0];
    const position = storedPosition.rows[0];
    if (order === undefined || position === undefined) throw new Error("Missing durable fill");
    expect(result.order).toEqual({
      id: order?.["id"],
      accountId: order?.["trading_account_id"],
      clientCommandId: order?.["client_command_id"],
      orderType: order?.["order_type"],
      side: order?.["side"],
      symbol: order?.["symbol"],
      requestedVolume: order?.["requested_volume"],
      requestedPrice: order?.["requested_price"],
      stopLoss: order?.["stop_loss"],
      takeProfit: order?.["take_profit"],
      status: order?.["status"],
      createdAt: order?.["created_at"],
      activatedAt: order?.["activated_at"],
      triggeredAt: order?.["triggered_at"],
      filledAt: order?.["filled_at"],
      cancelledAt: order?.["cancelled_at"],
      rejectedAt: order?.["rejected_at"],
      rejectionCode: order?.["rejection_code"],
      version: BigInt(order?.["version"]),
    });
    expect(result.position).toEqual({
      id: position?.["id"],
      tradingAccountId: position?.["trading_account_id"],
      symbol: position?.["symbol"],
      side: position?.["side"],
      initialVolume: position?.["initial_volume"],
      openVolume: position?.["open_volume"],
      entryPrice: position?.["entry_price"],
      requiredMargin: evidence.rows[0]?.required_margin,
      stopLoss: position?.["stop_loss"],
      takeProfit: position?.["take_profit"],
      openedAt: position?.["opened_at"],
      status: position?.["status"],
      version: BigInt(position?.["version"]),
    });
    expect(await durableCounts()).toEqual({ positions: "1", executions: "1" });
  });

  it.each(["LIMIT", "STOP"] as const)(
    "leaves PENDING %s execution to its later canonical contract",
    async (type) => {
      const orderId = await insertOrder({ type });
      const result = await persistence.persistOpeningExecution(
        execution(orderId, { expectedOrderStatus: "PENDING", slippageCategory: "STOP_TRIGGER" }),
      );
      expect(result).toEqual({ outcome: "STATUS_MISMATCH" });
      expect(await durableCounts()).toEqual({ positions: "0", executions: "0" });
      await expectOrderState(orderId, "PENDING", "0");
    },
  );

  it("rolls back position insertion when later execution insertion fails", async () => {
    const orderId = await insertOrder();
    await expect(
      persistence.persistOpeningExecution(execution(orderId, { executionId: "not-a-uuid" })),
    ).rejects.toMatchObject({ name: "OrderPersistenceFailure", cause: { code: "22P02" } });
    expect(await durableCounts()).toEqual({ positions: "0", executions: "0" });
    const order = await testDatabase.client.query<{ status: string; version: string }>(
      `SELECT status, version FROM orders WHERE id = $1`,
      [orderId],
    );
    expect(order.rows[0]).toEqual({ status: "ACCEPTED", version: "0" });
  });

  it("makes retry and concurrent execution exactly once", async () => {
    const orderId = await insertOrder();
    const [first, second] = await contend([execution(orderId), execution(orderId)]);
    expect([first?.outcome, second?.outcome].sort()).toEqual(["ALREADY_FILLED", "FILLED"]);
    expect(await persistence.persistOpeningExecution(execution(orderId))).toMatchObject({
      outcome: "ALREADY_FILLED",
    });
    expect(await durableCounts()).toEqual({ positions: "1", executions: "1" });
  });

  it("rejects inactive accounts, ownership mismatches and order status mismatches safely", async () => {
    const inactiveOrder = await insertOrder();
    await testDatabase.client.query(`UPDATE trading_accounts SET status = 'LOCKED' WHERE id = $1`, [
      accountId,
    ]);
    await expect(
      persistence.persistOpeningExecution(execution(inactiveOrder)),
    ).resolves.toMatchObject({
      outcome: "ACCOUNT_INACTIVE",
    });
    await testDatabase.client.query(`UPDATE trading_accounts SET status = 'ACTIVE' WHERE id = $1`, [
      accountId,
    ]);
    const mismatchOrder = await insertOrder();
    await expect(
      persistence.persistOpeningExecution(execution(mismatchOrder, { accountId: secondAccountId })),
    ).resolves.toMatchObject({ outcome: "ACCOUNT_MISMATCH" });
    const cancelledOrder = await insertOrder({ status: "CANCELLED" });
    await expect(
      persistence.persistOpeningExecution(execution(cancelledOrder)),
    ).resolves.toMatchObject({ outcome: "STATUS_MISMATCH" });
    expect(await durableCounts()).toEqual({ positions: "0", executions: "0" });
  });

  it("enforces the position boundary and resolved hedging policy", async () => {
    for (let count = 0; count < 9; count += 1) await insertPosition("BUY", `SYM${count}`);
    const tenth = await insertOrder({ symbol: "EURUSD" });
    await expect(persistence.persistOpeningExecution(execution(tenth))).resolves.toMatchObject({
      outcome: "FILLED",
    });
    const eleventh = await insertOrder({ symbol: "GBPUSD" });
    await expect(persistence.persistOpeningExecution(execution(eleventh))).resolves.toMatchObject({
      outcome: "POSITION_LIMIT_REACHED",
    });
  });

  it("does not apply a product position cap when the policy has no fixed limit", async () => {
    for (let count = 0; count < 10; count += 1) await insertPosition("BUY", `SYM${count}`);
    const order = await insertOrder();
    await expect(
      persistence.persistOpeningExecution(
        execution(order, { policy: { maxOpenPositions: null, hedgingRestricted: false } }),
      ),
    ).resolves.toMatchObject({ outcome: "FILLED" });
  });

  it("allows challenge hedging and same-direction positions", async () => {
    await insertPosition("SELL");
    const oppositeDirection = await insertOrder({ side: "BUY" });
    await expect(
      persistence.persistOpeningExecution(
        execution(oppositeDirection, {
          policy: { maxOpenPositions: null, hedgingRestricted: false },
        }),
      ),
    ).resolves.toMatchObject({ outcome: "FILLED" });
    const sameDirection = await insertOrder({ side: "SELL" });
    await expect(
      persistence.persistOpeningExecution(
        execution(sameDirection, { policy: { maxOpenPositions: null, hedgingRestricted: false } }),
      ),
    ).resolves.toMatchObject({
      outcome: "FILLED",
    });
    const allowed = await insertOrder({ side: "BUY" });
    await expect(
      persistence.persistOpeningExecution(
        execution(allowed, { policy: { maxOpenPositions: 10, hedgingRestricted: false } }),
      ),
    ).resolves.toMatchObject({ outcome: "FILLED" });
  });

  it("serializes competing fills at the last position slot even with a repeatable-read connection default", async () => {
    const database = independentDatabase("-c default_transaction_isolation=repeatable\\ read");
    try {
      const isolation = await database.query("SHOW default_transaction_isolation", []);
      expect(isolation.rows[0]?.["default_transaction_isolation"]).toBe("repeatable read");
      await insertPosition("BUY", "EURUSD");
      const inputs = [execution(await insertOrder()), execution(await insertOrder())].map(
        (input) => ({
          ...input,
          policy: { maxOpenPositions: 2, hedgingRestricted: true },
        }),
      );
      const results = await contend(inputs, undefined, new PostgresExecutionPersistence(database));
      expect(results.map((result) => result.outcome).sort()).toEqual([
        "FILLED",
        "POSITION_LIMIT_REACHED",
      ]);
      expect(await durableCounts()).toEqual({ positions: "2", executions: "1" });
      for (const [index, result] of results.entries()) {
        const input = inputs[index];
        if (input === undefined) throw new Error("Missing input");
        await expectOrderState(
          input.orderId,
          result.outcome === "FILLED" ? "FILLED" : "ACCEPTED",
          result.outcome === "FILLED" ? "1" : "0",
        );
      }
    } finally {
      await database.close();
    }
  });

  it("serializes opposite-side challenge fills so only one creates exposure", async () => {
    const inputs = [
      execution(await insertOrder({ side: "BUY" })),
      execution(await insertOrder({ side: "SELL" })),
    ];
    const results = await contend(inputs);
    expect(results.map((result) => result.outcome).sort()).toEqual([
      "FILLED",
      "HEDGING_RESTRICTED",
    ]);
    expect(await durableCounts()).toEqual({ positions: "1", executions: "1" });
  });

  it("rejects concurrent opposite-side fills against existing challenge exposure", async () => {
    await insertPosition("BUY", "EURUSD");
    const inputs = [
      execution(await insertOrder({ side: "SELL", symbol: "EURUSD" })),
      execution(await insertOrder({ side: "SELL", symbol: "EURUSD" })),
    ];
    const results = await contend(inputs);
    expect(results.map((result) => result.outcome)).toEqual([
      "HEDGING_RESTRICTED",
      "HEDGING_RESTRICTED",
    ]);
    expect(await durableCounts()).toEqual({ positions: "1", executions: "0" });
  });

  it("allows unrelated account execution while another account has overlapping blocked fills", async () => {
    const firstOrder = await insertOrder();
    const otherOrder = await insertOrder({ accountId: secondAccountId });
    const results = await contend([execution(firstOrder), execution(firstOrder)], async () => {
      await expect(
        persistence.persistOpeningExecution(execution(otherOrder, { accountId: secondAccountId })),
      ).resolves.toMatchObject({ outcome: "FILLED" });
      await expectOrderState(firstOrder, "ACCEPTED", "0");
      expect(await durableCounts()).toEqual({ positions: "1", executions: "1" });
    });
    expect(results.map((result) => result.outcome).sort()).toEqual(["ALREADY_FILLED", "FILLED"]);
    expect(await durableCounts()).toEqual({ positions: "2", executions: "2" });
  });

  it("observes an account status change committed while execution waits for the account lock", async () => {
    const orderId = await insertOrder();
    const blocker = await testDatabase.client.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("UPDATE trading_accounts SET status = 'LOCKED' WHERE id = $1", [accountId]);
    const result = persistence.persistOpeningExecution(execution(orderId));
    const settled = Promise.allSettled([result]);
    try {
      await waitForBlockedFills(1);
      await blocker.query("COMMIT");
      await expect(result).resolves.toEqual({ outcome: "ACCOUNT_INACTIVE" });
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await settled;
    }
    await expectOrderState(orderId, "ACCEPTED", "0");
    expect(await durableCounts()).toEqual({ positions: "0", executions: "0" });
  });

  it("locks the order and rechecks its status after a competing order update", async () => {
    const orderId = await insertOrder();
    const blocker = await testDatabase.client.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query(
      "UPDATE orders SET status = 'REJECTED', version = version + 1 WHERE id = $1",
      [orderId],
    );
    const result = persistence.persistOpeningExecution(execution(orderId));
    const settled = Promise.allSettled([result]);
    try {
      await waitForBlockedFills(1);
      await blocker.query("COMMIT");
      await expect(result).resolves.toEqual({ outcome: "STATUS_MISMATCH" });
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await settled;
    }
    await expectOrderState(orderId, "REJECTED", "1");
    expect(await durableCounts()).toEqual({ positions: "0", executions: "0" });
  });

  it("replays the exact durable order after success through a fresh database client", async () => {
    const input = execution(await insertOrder());
    const filled = await persistence.persistOpeningExecution(input);
    if (filled.outcome !== "FILLED") throw new Error("Expected a fill");
    const restarted = independentDatabase();
    try {
      await expect(
        new PostgresExecutionPersistence(restarted).persistOpeningExecution(input),
      ).resolves.toEqual({
        outcome: "ALREADY_FILLED",
        order: filled.order,
        position: filled.position,
      });
      await testDatabase.client.query(
        "UPDATE trading_accounts SET status = 'LOCKED' WHERE id = $1",
        [accountId],
      );
      await expect(
        new PostgresExecutionPersistence(restarted).persistOpeningExecution(
          execution(input.orderId),
        ),
      ).resolves.toEqual({
        outcome: "ALREADY_FILLED",
        order: filled.order,
        position: filled.position,
      });
      await expect(
        persistence.persistOpeningExecution({ ...input, accountId: secondAccountId }),
      ).resolves.toEqual({ outcome: "ACCOUNT_MISMATCH" });
    } finally {
      await restarted.close();
    }
    await expectOrderState(input.orderId, "FILLED", "1");
    expect(await durableCounts()).toEqual({ positions: "1", executions: "1" });
  });

  it("recognizes a committed fill after the commit response is lost and the client restarts", async () => {
    const database = independentDatabase();
    const connection = await database.pool.connect();
    let loseCommitResponse = true;
    connection.query = new Proxy(connection.query.bind(connection), {
      apply(target, receiver, args: unknown[]) {
        const response = Reflect.apply(target, receiver, args) as Promise<unknown>;
        if (args[0] === "COMMIT" && loseCommitResponse) {
          loseCommitResponse = false;
          return response.then(() => {
            throw new Error("Injected lost commit response");
          });
        }
        return response;
      },
    });
    connection.release();
    const input = execution(await insertOrder());
    try {
      await expect(
        new PostgresExecutionPersistence(database).persistOpeningExecution(input),
      ).rejects.toMatchObject({
        name: "OrderPersistenceFailure",
        cause: { message: "Injected lost commit response" },
      });
    } finally {
      await database.close();
    }
    const restarted = independentDatabase();
    try {
      await expect(
        new PostgresExecutionPersistence(restarted).persistOpeningExecution(
          execution(input.orderId),
        ),
      ).resolves.toMatchObject({
        outcome: "ALREADY_FILLED",
        order: { id: input.orderId, version: 1n },
      });
    } finally {
      await restarted.close();
    }
    expect(await durableCounts()).toEqual({ positions: "1", executions: "1" });
    const evidence = await testDatabase.client.query(
      "SELECT id, position_id FROM trade_executions WHERE order_id = $1",
      [input.orderId],
    );
    expect(evidence.rows).toEqual([{ id: input.executionId, position_id: input.positionId }]);
    await expectOrderState(input.orderId, "FILLED", "1");
  });

  it("rolls back both inserts when the final FILLED transition fails, then permits retry", async () => {
    const input = execution(await insertOrder());
    await testDatabase.client.query(
      `CREATE FUNCTION reject_test_fill() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'Injected final update failure'; END $$`,
      [],
    );
    await testDatabase.client.query(
      `CREATE TRIGGER reject_test_fill BEFORE UPDATE ON orders
      FOR EACH ROW WHEN (NEW.status = 'FILLED') EXECUTE FUNCTION reject_test_fill()`,
      [],
    );
    try {
      await expect(persistence.persistOpeningExecution(input)).rejects.toMatchObject({
        name: "OrderPersistenceFailure",
        cause: { code: "P0001" },
      });
      expect(await durableCounts()).toEqual({ positions: "0", executions: "0" });
      await expectOrderState(input.orderId, "ACCEPTED", "0");
    } finally {
      await testDatabase.client.query("DROP TRIGGER reject_test_fill ON orders", []);
      await testDatabase.client.query("DROP FUNCTION reject_test_fill()", []);
    }
    await expect(persistence.persistOpeningExecution(input)).resolves.toMatchObject({
      outcome: "FILLED",
    });
    expect(await durableCounts()).toEqual({ positions: "1", executions: "1" });
  });

  it.each(["PENDING", "TRIGGERED", "CANCELLED", "REJECTED", "EXPIRED"] as const)(
    "rejects MARKET status %s",
    async (status) => {
      const orderId = await insertOrder({ status });
      await expect(persistence.persistOpeningExecution(execution(orderId))).resolves.toEqual({
        outcome: "STATUS_MISMATCH",
      });
      await expectOrderState(orderId, status, "0");
      expect(await durableCounts()).toEqual({ positions: "0", executions: "0" });
    },
  );

  it.each(["PENDING", "LOCKED", "BREACH_PROCESSING", "FAILED", "CLOSED", "ARCHIVED"])(
    "rejects account status %s",
    async (status) => {
      const orderId = await insertOrder();
      await testDatabase.client.query("UPDATE trading_accounts SET status = $2 WHERE id = $1", [
        accountId,
        status,
      ]);
      await expect(persistence.persistOpeningExecution(execution(orderId))).resolves.toEqual({
        outcome: "ACCOUNT_INACTIVE",
      });
      await expectOrderState(orderId, "ACCEPTED", "0");
      expect(await durableCounts()).toEqual({ positions: "0", executions: "0" });
    },
  );

  it("returns NOT_FOUND without durable effects", async () => {
    await expect(persistence.persistOpeningExecution(execution(randomUUID()))).resolves.toEqual({
      outcome: "NOT_FOUND",
    });
    expect(await durableCounts()).toEqual({ positions: "0", executions: "0" });
  });

  it("excludes pending orders and CLOSED positions from exposure", async () => {
    await insertOrder({ type: "LIMIT", side: "SELL" });
    await insertOrder({ type: "STOP", side: "SELL" });
    await insertPosition("SELL", "NAS100", "CLOSED");
    await expect(
      persistence.persistOpeningExecution(
        execution(await insertOrder(), {
          policy: { maxOpenPositions: 1, hedgingRestricted: true },
        }),
      ),
    ).resolves.toMatchObject({ outcome: "FILLED" });
    expect(await durableCounts()).toEqual({ positions: "2", executions: "1" });
  });

  it("includes CLOSING positions in the position limit and hedging exposure", async () => {
    await insertPosition("SELL", "NAS100", "CLOSING");
    const input = execution(await insertOrder());
    await expect(
      persistence.persistOpeningExecution({
        ...input,
        policy: { maxOpenPositions: 1, hedgingRestricted: true },
      }),
    ).resolves.toEqual({ outcome: "POSITION_LIMIT_REACHED" });
    await expect(persistence.persistOpeningExecution(input)).resolves.toEqual({
      outcome: "HEDGING_RESTRICTED",
    });
    expect(await durableCounts()).toEqual({ positions: "1", executions: "0" });
  });

  it("does not apply challenge hedging restrictions to FUNDED accounts", async () => {
    await promoteWeeklyTradingFixtureToFunded(testDatabase, accountId, NOW);
    await seedVerifiedCalendarFixture(testDatabase, NOW);
    await insertPosition("SELL");
    await expect(
      persistence.persistOpeningExecution(execution(await insertOrder())),
    ).resolves.toMatchObject({ outcome: "FILLED" });
    expect(await durableCounts()).toEqual({ positions: "2", executions: "1" });
  });

  it("preserves all 24 decimal digits without Number conversion", async () => {
    const orderId = await insertOrder();
    const exact = "9999999999999999.12345678";
    await testDatabase.client.query("UPDATE orders SET requested_volume = $2 WHERE id = $1", [
      orderId,
      exact,
    ]);
    const input = execution(orderId, {
      rawProviderBid: exact,
      rawProviderAsk: exact,
      effectiveBid: exact,
      effectiveAsk: exact,
      baseExecutionPrice: exact,
      executionPrice: exact,
      commission: `-${exact}`,
    });
    await expect(persistence.persistOpeningExecution(input)).resolves.toMatchObject({
      outcome: "FILLED",
      position: { entryPrice: exact, initialVolume: exact, openVolume: exact },
    });
    const evidence = await testDatabase.client.query(
      "SELECT volume, raw_provider_bid, raw_provider_ask, effective_bid, effective_ask, base_execution_price, execution_price, commission FROM trade_executions WHERE order_id = $1",
      [orderId],
    );
    expect(evidence.rows[0]).toEqual({
      volume: exact,
      raw_provider_bid: exact,
      raw_provider_ask: exact,
      effective_bid: exact,
      effective_ask: exact,
      base_execution_price: exact,
      execution_price: exact,
      commission: `-${exact}`,
    });
  });

  it.each([
    "rawProviderBid",
    "rawProviderAsk",
    "effectiveBid",
    "effectiveAsk",
    "spreadMarkupPoints",
    "slippagePoints",
    "baseExecutionPrice",
    "executionPrice",
    "commission",
    "swap",
  ] as const)("rejects %s precision PostgreSQL would round", async (field) => {
    const input = execution(await insertOrder(), { [field]: "1.123456789" });
    await expect(persistence.persistOpeningExecution(input)).rejects.toMatchObject({
      name: "OrderPersistenceFailure",
    });
    await expectOrderState(input.orderId, "ACCEPTED", "0");
    expect(await durableCounts()).toEqual({ positions: "0", executions: "0" });
  });

  it.each([undefined, "", "-1", "NaN", 1000])(
    "fails closed for unavailable or noncanonical margin %s",
    async (requiredMargin) => {
      const input = execution(await insertOrder(), { requiredMargin: requiredMargin as string });
      await expect(persistence.persistOpeningExecution(input)).rejects.toMatchObject({
        name: "OrderPersistenceFailure",
      });
      expect(await durableCounts()).toEqual({ positions: "0", executions: "0" });
    },
  );

  it("does not mutate settled balances, P&L, margin snapshots or settlement records", async () => {
    const before = await testDatabase.client.query("SELECT * FROM trading_accounts WHERE id = $1", [
      accountId,
    ]);
    await expect(
      persistence.persistOpeningExecution(execution(await insertOrder())),
    ).resolves.toMatchObject({ outcome: "FILLED" });
    const after = await testDatabase.client.query("SELECT * FROM trading_accounts WHERE id = $1", [
      accountId,
    ]);
    expect(after.rows).toEqual(before.rows);
    const records = await testDatabase.client.query(
      `SELECT
      (SELECT count(*) FROM ledger_entries)::text AS ledger_entries,
      (SELECT count(*) FROM ledger_transactions)::text AS ledger_transactions,
      (SELECT count(*) FROM payout_requests)::text AS payouts,
      (SELECT count(*) FROM balance_adjustments)::text AS adjustments,
      (SELECT count(*) FROM outbox_messages)::text AS outbox`,
      [],
    );
    expect(records.rows[0]).toEqual({
      ledger_entries: "0",
      ledger_transactions: "0",
      payouts: "0",
      adjustments: "0",
      outbox: "0",
    });
  });

  // PV-ROLLING-MODEL-002 Phase 3 (U3): lifecycle hooks of opening fills.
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

  /** Maps the account to an OPEN evaluation lifecycle activated `hoursBeforeNow` hours ago. */
  async function openLifecycle(forAccount: string, hoursBeforeNow: number): Promise<string> {
    const lifecycleId = randomUUID();
    const activatedAt = new Date(NOW.getTime() - hoursBeforeNow * HOUR);
    const journey = await testDatabase.client.query<{ challenge_id: string }>(
      `SELECT p.challenge_id FROM challenge_phases p
         JOIN challenge_phase_attempts a ON a.challenge_phase_id = p.id
        WHERE a.trading_account_id = $1`,
      [forAccount],
    );
    await testDatabase.client.query(
      `INSERT INTO account_lifecycles (id, scope, challenge_id, state, version)
       VALUES ($1, 'EVALUATION', $2, 'PENDING_ACTIVATION', 0)`,
      [lifecycleId, journey.rows[0]?.challenge_id],
    );
    await testDatabase.client.query(
      `INSERT INTO account_lifecycle_accounts (trading_account_id, lifecycle_id, ordinal)
       VALUES ($1, $2, 1)`,
      [forAccount, lifecycleId],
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
      event_kind: string;
      actor_class: string;
      reason_code: string;
      effective_at: Date;
    }>(
      `SELECT event_kind, actor_class, reason_code, effective_at
         FROM account_activity_events ORDER BY effective_at, id`,
      [],
    );
    return result.rows;
  }

  // A BUY LIMIT at 20000 may only fill at or below its price.
  const BUY_LIMIT_PRICES = {
    rawProviderBid: "19999.5",
    rawProviderAsk: "19999.7",
    effectiveBid: "19999.45",
    effectiveAsk: "19999.75",
    baseExecutionPrice: "19999.75",
    executionPrice: "19999.8",
  } as const;

  async function fillTables() {
    const result = await testDatabase.client.query<{ positions: string; executions: string }>(
      `SELECT (SELECT COUNT(*) FROM positions)::text AS positions,
              (SELECT COUNT(*) FROM trade_executions)::text AS executions`,
      [],
    );
    return result.rows[0];
  }

  it("ENG-INERT-fill fills market and triggered orders without touching any lifecycle table", async () => {
    const market = await insertOrder();
    await expect(persistence.persistOpeningExecution(execution(market))).resolves.toMatchObject({
      outcome: "FILLED",
      order: { id: market, status: "FILLED", version: 1n },
    });
    const limit = await insertOrder({ type: "LIMIT", status: "TRIGGERED" });
    await expect(
      persistence.persistOpeningExecution(
        execution(limit, { expectedOrderStatus: "TRIGGERED", ...BUY_LIMIT_PRICES }),
      ),
    ).resolves.toMatchObject({ outcome: "FILLED", order: { id: limit, status: "FILLED" } });
    expect(await fillTables()).toEqual({ positions: "2", executions: "2" });
    expect(await lifecycleTableCounts()).toEqual({
      account_lifecycles: "0",
      account_lifecycle_accounts: "0",
      account_lifecycle_holds: "0",
      account_activity_events: "0",
      account_liquidation_intents: "0",
    });
  });

  it("ENG-FILL-activity records TRADE_OPENED for market (TRADER) and pending (TRADER_AUTOMATION) fills", async () => {
    const lifecycleId = await openLifecycle(accountId, 48);
    const market = await insertOrder();
    const marketInput = execution(market);
    await expect(persistence.persistOpeningExecution(marketInput)).resolves.toMatchObject({
      outcome: "FILLED",
    });
    expect(await activityEvents()).toEqual([
      { event_kind: "TRADE_OPENED", actor_class: "TRADER", reason_code: "OPEN", effective_at: NOW },
    ]);
    expect(await lifecycleRow(lifecycleId)).toMatchObject({
      version: "2",
      last_qualifying_activity_at: NOW,
      inactivity_deadline_at: new Date(NOW.getTime() + 240 * HOUR),
    });

    const later = new Date(NOW.getTime() + HOUR);
    await setDatabaseRiskClock(testDatabase, later);
    const limit = await insertOrder({ type: "LIMIT", status: "TRIGGERED" });
    await expect(
      persistence.persistOpeningExecution(
        execution(limit, {
          expectedOrderStatus: "TRIGGERED",
          executedAt: later,
          ...BUY_LIMIT_PRICES,
        }),
      ),
    ).resolves.toMatchObject({ outcome: "FILLED" });
    expect(
      (await activityEvents()).map((event) => [event.actor_class, event.effective_at]),
    ).toEqual([
      ["TRADER", NOW],
      ["TRADER_AUTOMATION", later],
    ]);
    expect(await lifecycleRow(lifecycleId)).toMatchObject({
      version: "3",
      last_qualifying_activity_at: later,
      inactivity_deadline_at: new Date(later.getTime() + 240 * HOUR),
    });
    const outbox = await testDatabase.client.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM outbox_messages WHERE event_type = 'AccountQualifyingActivityRecorded'",
      [],
    );
    expect(outbox.rows[0]?.count).toBe("2");
  });

  it("ENG-FILL-replay records nothing and an ALREADY_FILLED replay takes no lifecycle lock", async () => {
    const lifecycleId = await openLifecycle(accountId, 48);
    const orderId = await insertOrder();
    const input = execution(orderId);
    await persistence.persistOpeningExecution(input);
    const before = await lifecycleRow(lifecycleId);
    const holder = await testDatabase.client.pool.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM account_lifecycles WHERE id = $1 FOR UPDATE", [
        lifecycleId,
      ]);
      // The replay finishes while another session holds the lifecycle row: it never asks for it.
      await expect(
        persistence.persistOpeningExecution({
          ...input,
          executionId: randomUUID(),
          positionId: randomUUID(),
        }),
      ).resolves.toMatchObject({ outcome: "ALREADY_FILLED" });
      // Control: a first fill on the same lifecycle does wait for that row.
      const second = await insertOrder();
      const blocked = persistence.persistOpeningExecution(execution(second));
      await expect
        .poll(
          async () => {
            const result = await testDatabase.client.query<{ count: string }>(
              `SELECT count(*)::text AS count FROM pg_stat_activity
                WHERE datname = current_database() AND wait_event_type = 'Lock'`,
              [],
            );
            return Number(result.rows[0]?.count);
          },
          { timeout: 3000, interval: 10 },
        )
        .toBeGreaterThanOrEqual(1);
      await holder.query("ROLLBACK");
      await expect(blocked).resolves.toMatchObject({ outcome: "FILLED" });
    } finally {
      holder.release();
    }
    expect(await activityEvents()).toHaveLength(2);
    expect(before).toMatchObject({ version: "2" });
  });

  it("ENG-FILL-rollback removes position, execution, event and deadline move together", async () => {
    const lifecycleId = await openLifecycle(accountId, 48);
    const before = await lifecycleRow(lifecycleId);
    const orderId = await insertOrder();
    await testDatabase.client.query(
      `CREATE FUNCTION public.eng_fill_forced_failure() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN RAISE EXCEPTION 'ENG_FILL_FORCED_FAILURE'; END $$`,
      [],
    );
    await testDatabase.client.query(
      `CREATE TRIGGER eng_fill_forced_failure AFTER UPDATE ON account_lifecycles
         FOR EACH ROW WHEN (NEW.last_qualifying_activity_at IS DISTINCT FROM OLD.last_qualifying_activity_at)
         EXECUTE FUNCTION public.eng_fill_forced_failure()`,
      [],
    );
    try {
      await expect(persistence.persistOpeningExecution(execution(orderId))).rejects.toMatchObject({
        name: "OrderPersistenceFailure",
      });
    } finally {
      await testDatabase.client.query(
        "DROP TRIGGER eng_fill_forced_failure ON account_lifecycles",
        [],
      );
      await testDatabase.client.query("DROP FUNCTION public.eng_fill_forced_failure()", []);
    }
    expect(await fillTables()).toEqual({ positions: "0", executions: "0" });
    expect(await activityEvents()).toEqual([]);
    expect(await lifecycleRow(lifecycleId)).toEqual(before);
    await expectOrderState(orderId, "ACCEPTED", "0");
  });

  it("ENG-FILL-deadline refuses the fill at the deadline: no position, no execution, order stays ACCEPTED", async () => {
    const lifecycleId = await openLifecycle(accountId, 240);
    const orderId = await insertOrder();
    await expect(persistence.persistOpeningExecution(execution(orderId))).rejects.toMatchObject({
      name: "TradingEntitlementError",
      code: "ACCOUNT_NOT_ACTIVE",
    });
    expect(await fillTables()).toEqual({ positions: "0", executions: "0" });
    await expectOrderState(orderId, "ACCEPTED", "0");
    expect(await activityEvents()).toEqual([]);
    expect(await lifecycleRow(lifecycleId)).toMatchObject({
      state: "PERMANENTLY_CLOSED",
      terminal_reasons: ["INACTIVITY"],
      terminal_effective_at: NOW,
    });
  });

  // PV-ROLLING-MODEL-002 Phase 4 (U3): an unreconciled liquidation duty blocks fills.
  async function insertDutyIntent(lifecycleId: string): Promise<void> {
    await testDatabase.client.query(
      `INSERT INTO account_liquidation_intents
         (id, lifecycle_id, trading_account_id, cause, source_generation_key, required_at, available_at)
       VALUES ($1, $2, $3, 'SUBSCRIPTION_EXPIRY', $4, $5, $5)`,
      [
        randomUUID(),
        lifecycleId,
        accountId,
        `gen-${randomUUID()}`,
        new Date(NOW.getTime() - 60_000),
      ],
    );
  }

  it("ENG-GATE-fill refuses an ACCEPTED fill while a duty is unreconciled, but a FILLED replay is unchanged", async () => {
    const lifecycleId = await openLifecycle(accountId, 48);
    const filled = await insertOrder();
    const filledInput = execution(filled);
    await persistence.persistOpeningExecution(filledInput);
    const orderId = await insertOrder();
    await insertDutyIntent(lifecycleId);
    await expect(persistence.persistOpeningExecution(execution(orderId))).rejects.toMatchObject({
      name: "TradingEntitlementError",
      code: "ACCOUNT_NOT_ACTIVE",
    });
    expect(await fillTables()).toEqual({ positions: "1", executions: "1" });
    await expectOrderState(orderId, "ACCEPTED", "0");
    await expect(
      persistence.persistOpeningExecution({
        ...filledInput,
        executionId: randomUUID(),
        positionId: randomUUID(),
      }),
    ).resolves.toMatchObject({ outcome: "ALREADY_FILLED" });
    expect(await fillTables()).toEqual({ positions: "1", executions: "1" });
  });

  it("ENG-GATE-restart does not fill an ACCEPTED order after restart while a duty is unreconciled", async () => {
    const lifecycleId = await openLifecycle(accountId, 48);
    const orderId = await insertOrder();
    await insertDutyIntent(lifecycleId);
    const test = await recoveryRuntime();
    try {
      await expect(test.runtime.start()).resolves.toMatchObject({ phase: "READY" });
      await test.recovery.recover();
      await test.recovery.recover();
      expect(await fillTables()).toEqual({ positions: "0", executions: "0" });
      await expectOrderState(orderId, "ACCEPTED", "0");
    } finally {
      await test.runtime.stop();
    }
  });
});
