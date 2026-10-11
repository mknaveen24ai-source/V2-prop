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
import { EngineAccountLifecycleService } from "../application/engine-account-lifecycle-service.js";
import { EngineRuntime } from "../application/index.js";
import { PostgresEngineHydrationRepository } from "./postgres-engine-hydration.js";
import { PostgresSingleEngineOwnership } from "./postgres-engine-ownership.js";

const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);
const NOW = new Date("2026-09-02T12:00:00.000Z");

function readyMarketData() {
  return {
    start: () => Promise.resolve(),
    updateRequiredSymbols: () => undefined,
    isReady: () => true,
    reconcile: () => true,
    onStateChange: () => () => undefined,
    stopAccepting: () => undefined,
    stop: () => Promise.resolve(),
  };
}

describe("Day 29 Engine runtime against PostgreSQL", () => {
  let testDatabase: IsolatedTestDatabase;

  beforeAll(async () => {
    const config = loadDatabaseToolingConfig();
    testDatabase = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(config),
      migrationsFolder,
    });
  }, 30_000);

  beforeEach(async () => resetDatabaseTables(testDatabase));

  afterAll(async () => {
    if (testDatabase !== undefined) {
      await testDatabase.close();
      await testDatabase.destroy();
    }
  }, 30_000);

  async function seedRuntimeState() {
    const userId = randomUUID();
    const activeAccountId = randomUUID();
    const archivedAccountId = randomUUID();
    const positionId = randomUUID();
    const orderId = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO users
         (id, display_number, email_normalized, email_original, status, created_at, updated_at)
       VALUES ($1, 290001, 'engine-runtime@example.test', 'engine-runtime@example.test',
               'ACTIVE', $2, $2)`,
      [userId, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO trading_accounts
         (id, user_id, public_account_id, purpose, currency, starting_balance, balance,
          equity_snapshot, floating_pnl_snapshot, realized_pnl_snapshot, used_margin_snapshot,
          status, rule_snapshot, rule_snapshot_version, created_at, updated_at, activated_at, version)
       VALUES
         ($1, $3, 'PF-D29-ACTIVE', 'CHALLENGE', 'USD', '100000', '100100', '100125', '25',
          '100', '1000', 'ACTIVE', '{"dailyLossPercent":"5"}'::jsonb, 2, $4, $4, $4, 7),
         ($2, $3, 'PF-D29-ARCHIVED', 'CHALLENGE', 'USD', '100000', '100000', '100000', '0',
          '0', '0', 'ARCHIVED', '{"dailyLossPercent":"5"}'::jsonb, 1, $4, $4, $4, 1)`,
      [activeAccountId, archivedAccountId, userId, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO daily_risk_states
         (id, trading_account_id, broker_trading_day, reference_balance, reference_equity,
          daily_reference, daily_floor, reference_source, captured_at, rule_snapshot_version)
       VALUES
         ($1, $3, '2026-09-01', '100000', '100000', '100000', '95000',
          'STARTING_BALANCE', $4, 1),
         ($2, $3, '2026-09-02', '100100', '100125', '100125', '95125',
          'EOD_MAX', $4, 2)`,
      [randomUUID(), randomUUID(), activeAccountId, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO drawdown_states
         (trading_account_id, drawdown_type, highest_balance, reference_balance,
          current_floor, rule_percent, updated_at, version)
       VALUES ($1, 'TRAILING_BALANCE', '100100', NULL, '90090', '10', $2, 3)`,
      [activeAccountId, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO positions
         (id, trading_account_id, symbol, side, initial_volume, open_volume, entry_price,
          stop_loss, take_profit, opened_at, status, version)
       VALUES ($1, $2, 'EURUSD', 'BUY', '1', '0.75', '1.10000', '1.09000', '1.12000',
               $3, 'OPEN', 4)`,
      [positionId, activeAccountId, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO trade_executions
         (id, trading_account_id, position_id, execution_type, symbol, side, volume,
          execution_price, required_margin, executed_at, created_at)
       VALUES ($1, $2, $3, 'OPEN', 'EURUSD', 'BUY', '1', '1.10000', '2750', $4, $4)`,
      [randomUUID(), activeAccountId, positionId, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO orders
         (id, trading_account_id, client_command_id, order_type, side, symbol, requested_volume,
          requested_price, status, created_at, version)
       VALUES ($1, $2, 'day29-command', 'STOP', 'SELL', 'GBPUSD', '2', '1.25000',
               'PENDING', $3, 5)`,
      [orderId, activeAccountId, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO account_events
         (id, trading_account_id, sequence, event_type, payload, occurred_at, created_at)
       VALUES ($1, $2, 3, 'RuntimeFixture', '{}'::jsonb, $3, $3)`,
      [randomUUID(), activeAccountId, NOW],
    );
    return { userId, activeAccountId, archivedAccountId, positionId, orderId };
  }

  it("hydrates only operational accounts and rebuilds durable hot state", async () => {
    const ids = await seedRuntimeState();
    const repository = new PostgresEngineHydrationRepository(testDatabase.client);
    const snapshot = await repository.load();

    expect(snapshot.accounts).toHaveLength(1);
    expect(snapshot.accounts[0]).toMatchObject({
      id: ids.activeAccountId,
      userId: ids.userId,
      status: "ACTIVE",
      riskAvailability: "UNAVAILABLE",
      riskAsOf: null,
      ruleSnapshotVersion: 2,
      version: 7n,
      nextEventSequence: 4n,
      dailyRiskState: { brokerTradingDay: "2026-09-02", ruleSnapshotVersion: 2 },
      drawdownState: { drawdownType: "TRAILING_BALANCE", version: 3n },
    });
    expect(snapshot.accounts[0]?.positions[0]).toMatchObject({
      id: ids.positionId,
      openVolume: "0.75000000",
      requiredMargin: "2750.00000000",
      version: 4n,
    });
    expect(snapshot.accounts[0]?.pendingOrders[0]).toMatchObject({
      id: ids.orderId,
      orderType: "STOP",
      version: 5n,
    });
    expect(snapshot.accounts.some((account) => account.id === ids.archivedAccountId)).toBe(false);

    const runtime = new EngineRuntime(
      "engine-integration",
      repository,
      new PostgresSingleEngineOwnership(testDatabase.client),
      readyMarketData(),
    );
    expect(await runtime.start()).toMatchObject({
      phase: "READY",
      ready: true,
      accountCount: 1,
      positionCount: 1,
      pendingOrderCount: 1,
      symbolCount: 2,
    });
    await runtime.stop();
  });

  it("allows exactly one active Engine owner and releases ownership on shutdown", async () => {
    const first = new PostgresSingleEngineOwnership(testDatabase.client);
    const second = new PostgresSingleEngineOwnership(testDatabase.client);

    expect(await first.acquire()).toBe(true);
    expect(await second.acquire()).toBe(false);
    await first.release();
    expect(await second.acquire()).toBe(true);
    await second.release();
  });

  it("keeps PostgreSQL ownership until accepted account work drains", async () => {
    const ids = await seedRuntimeState();
    const repository = new PostgresEngineHydrationRepository(testDatabase.client);
    const runtime = new EngineRuntime(
      "engine-draining-owner",
      repository,
      new PostgresSingleEngineOwnership(testDatabase.client),
      readyMarketData(),
    );
    await runtime.start();
    let finishCommand: (() => void) | undefined;
    const commandGate = new Promise<void>((resolve) => {
      finishCommand = resolve;
    });
    const command = runtime.executeAccountCommand(ids.activeAccountId, async () => {
      await commandGate;
    });
    await Promise.resolve();

    const stopped = runtime.stop();
    expect(runtime.status()).toMatchObject({ phase: "STOPPING", ready: false });
    const blockedRuntime = new EngineRuntime(
      "engine-blocked-during-drain",
      repository,
      new PostgresSingleEngineOwnership(testDatabase.client),
      readyMarketData(),
    );
    expect(await blockedRuntime.start()).toMatchObject({
      phase: "OWNERSHIP_UNRESOLVED",
      ready: false,
    });

    finishCommand?.();
    await command;
    await stopped;

    const successorRuntime = new EngineRuntime(
      "engine-successor-after-drain",
      repository,
      new PostgresSingleEngineOwnership(testDatabase.client),
      readyMarketData(),
    );
    expect(await successorRuntime.start()).toMatchObject({ phase: "READY", ready: true });
    await successorRuntime.stop();
  });
  it("rehydrates a durable daily rollover event without losing positions or pending orders", async () => {
    const ids = await seedRuntimeState();
    const repository = new PostgresEngineHydrationRepository(testDatabase.client);
    const runtime = new EngineRuntime(
      "rollover-reload",
      repository,
      new PostgresSingleEngineOwnership(testDatabase.client),
      readyMarketData(),
    );
    await runtime.start();
    try {
      await testDatabase.client.query(
        "INSERT INTO daily_risk_states(id,trading_account_id,broker_trading_day,reference_balance,reference_equity,daily_reference,daily_floor,reference_source,captured_at,rule_snapshot_version) VALUES($1,$2,'2026-09-03',100100,100125,100100,95095,'EOD_MAX',$3,2)",
        [randomUUID(), ids.activeAccountId, new Date("2026-09-03T00:00:00Z")],
      );
      await testDatabase.client.query("UPDATE trading_accounts SET version=version+1 WHERE id=$1", [
        ids.activeAccountId,
      ]);
      await testDatabase.client.query(
        "INSERT INTO outbox_messages(id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,attempt_count) VALUES($1,'DailyRiskRolledOver','TradingAccount',$2,$3::jsonb,$4,$4,0)",
        [
          randomUUID(),
          ids.activeAccountId,
          JSON.stringify({ tradingAccountId: ids.activeAccountId }),
          NOW,
        ],
      );
      const lifecycle = new EngineAccountLifecycleService(
        testDatabase.client,
        runtime,
        repository,
        { now: () => NOW },
      );
      expect(await lifecycle.poll()).toMatchObject({ claimed: 1, added: 1, completed: 1 });
      expect(runtime.hotState?.requireAccount(ids.activeAccountId)).toMatchObject({
        version: 8n,
        dailyRiskState: {
          brokerTradingDay: "2026-09-03",
          dailyReference: "100100.00000000",
          dailyFloor: "95095.00000000",
        },
        positions: [{ id: ids.positionId }],
        pendingOrders: [{ id: ids.orderId }],
      });
      expect(await lifecycle.poll()).toMatchObject({ claimed: 0, completed: 0 });
      await testDatabase.client.query(
        "INSERT INTO outbox_messages(id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,attempt_count) VALUES($1,'DailyRiskRolledOver','TradingAccount',$2,$3::jsonb,$4,$4,0)",
        [
          randomUUID(),
          ids.activeAccountId,
          JSON.stringify({ tradingAccountId: ids.activeAccountId, utcDay: "2026-09-01" }),
          NOW,
        ],
      );
      expect(await lifecycle.poll()).toMatchObject({ claimed: 1, completed: 1 });
      expect(runtime.hotState?.requireAccount(ids.activeAccountId)).toMatchObject({
        version: 8n,
        dailyRiskState: {
          brokerTradingDay: "2026-09-03",
          dailyReference: "100100.00000000",
          dailyFloor: "95095.00000000",
        },
        positions: [{ id: ids.positionId }],
        pendingOrders: [{ id: ids.orderId }],
      });
    } finally {
      await runtime.stop();
    }
  });
});
