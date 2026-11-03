import { seedVerifiedCalendarFixture } from "@propfirm/database/test-utils";
import {
  promoteWeeklyTradingFixtureToFunded,
  seedWeeklyTradingFixture,
} from "@propfirm/database/test-utils";
import { setDatabaseRiskClock } from "@propfirm/database/test-utils";
import { queryBalanceFixture } from "@propfirm/database/test-utils";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  insertChallengeCheckoutFixture,
  resetDatabaseTables,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { createLaunchSymbolRegistry, MockMarketDataProvider } from "@propfirm/providers";
import type { Clock } from "@propfirm/shared/time";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { EngineMarketData, QuoteStore } from "../../market-data/index.js";
import { EngineRuntime } from "../../runtime/application/index.js";
import {
  PostgresEngineHydrationRepository,
  PostgresSingleEngineOwnership,
} from "../../runtime/infrastructure/index.js";
import { OrderCommandError, OrderService } from "../application/index.js";
import type { PlaceOrderCommand } from "../domain/index.js";
import { PostgresOrderPersistence } from "./postgres-order-persistence.js";

const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);
const NOW = new Date("2026-09-07T12:00:00.000Z");

class FixedClock implements Clock {
  #now = new Date(NOW);

  now() {
    return new Date(this.#now);
  }

  advance(milliseconds: number) {
    this.#now = new Date(this.#now.getTime() + milliseconds);
  }
}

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

function command(accountId: string, overrides: Partial<PlaceOrderCommand> = {}): PlaceOrderCommand {
  return {
    accountId,
    clientCommandId: randomUUID(),
    orderType: "MARKET",
    side: "BUY",
    symbol: "NAS100",
    requestedVolume: "1",
    ...overrides,
  };
}

// This test-local helper keeps cleanup observable without replacing the race's primary failure.
interface LockRaceConnection {
  query(text: string, parameters?: unknown[]): Promise<unknown>;
  release(discard?: boolean): void;
}

async function withLockRaceTransaction(
  connect: () => Promise<LockRaceConnection>,
  stopRuntime: () => Promise<unknown>,
  operation: (transaction: LockRaceConnection, commit: () => Promise<void>) => Promise<void>,
): Promise<void> {
  let transaction: LockRaceConnection | undefined;
  let transactionOpen = false;
  let operationFailed = false;
  let primaryError: unknown;
  const errors = new Set<unknown>();

  try {
    transaction = await connect();
    // A failed BEGIN can leave an uncertain transaction state; try rollback before reuse.
    transactionOpen = true;
    await transaction.query("BEGIN");
    const connection = transaction;
    await operation(connection, async () => {
      await connection.query("COMMIT");
      transactionOpen = false;
    });
  } catch (error: unknown) {
    operationFailed = true;
    primaryError = error;
    errors.add(error);
  }

  let discard = false;
  if (transaction !== undefined) {
    if (transactionOpen) {
      try {
        await transaction.query("ROLLBACK");
      } catch (error: unknown) {
        discard = true;
        errors.add(error);
      }
    }
    try {
      transaction.release(discard);
    } catch (error: unknown) {
      errors.add(error);
    }
  }
  try {
    await stopRuntime();
  } catch (error: unknown) {
    errors.add(error);
  }

  if (errors.size > 1) {
    throw new AggregateError([...errors], "Account-lock race and cleanup failed", {
      cause: operationFailed ? primaryError : [...errors][0],
    });
  }
  if (errors.size === 1) throw [...errors][0];
}

function lockRaceCleanupHarness(failures: Record<string, Error> = {}) {
  const calls: string[] = [];
  const transaction = {
    query: vi.fn((sql: string) => {
      calls.push(sql);
      return failures[sql] === undefined ? Promise.resolve() : Promise.reject(failures[sql]);
    }),
    release: vi.fn((discard?: boolean) => {
      calls.push(discard ? "DISCARD" : "RELEASE");
      if (failures["release"] !== undefined) throw failures["release"];
    }),
  };
  const connect = vi.fn(() => {
    calls.push("CONNECT");
    return failures["connect"] === undefined
      ? Promise.resolve(transaction)
      : Promise.reject(failures["connect"]);
  });
  const stop = vi.fn(() => {
    calls.push("STOP");
    return failures["stop"] === undefined ? Promise.resolve() : Promise.reject(failures["stop"]);
  });
  return { calls, transaction, connect, stop };
}

describe("account-lock race cleanup", () => {
  it("releases a committed transaction before stopping the runtime", async () => {
    const h = lockRaceCleanupHarness();
    await withLockRaceTransaction(h.connect, h.stop, async (_transaction, commit) => commit());
    expect(h.calls).toEqual(["CONNECT", "BEGIN", "COMMIT", "RELEASE", "STOP"]);
  });

  it("stops the runtime when connection acquisition fails", async () => {
    const failure = new Error("connect failed");
    const h = lockRaceCleanupHarness({ connect: failure });
    await expect(withLockRaceTransaction(h.connect, h.stop, vi.fn())).rejects.toBe(failure);
    expect(h.calls).toEqual(["CONNECT", "STOP"]);
  });

  it.each(["BEGIN", "operation", "COMMIT"])(
    "rolls back and releases after failure at %s",
    async (stage) => {
      const failure = new Error(stage);
      const h = lockRaceCleanupHarness({ [stage]: failure });
      await expect(
        withLockRaceTransaction(h.connect, h.stop, async (_transaction, commit) => {
          if (stage === "operation") throw failure;
          await commit();
        }),
      ).rejects.toBe(failure);
      expect(h.calls).toEqual([
        "CONNECT",
        "BEGIN",
        ...(stage === "COMMIT" ? ["COMMIT"] : []),
        "ROLLBACK",
        "RELEASE",
        "STOP",
      ]);
    },
  );

  it("preserves an assertion failure after commit without rolling back", async () => {
    const failure = new Error("assertion failed");
    const h = lockRaceCleanupHarness();
    await expect(
      withLockRaceTransaction(h.connect, h.stop, async (_transaction, commit) => {
        await commit();
        throw failure;
      }),
    ).rejects.toBe(failure);
    expect(h.calls).toEqual(["CONNECT", "BEGIN", "COMMIT", "RELEASE", "STOP"]);
  });

  it("discards after rollback failure and preserves all failures in order", async () => {
    const primary = new Error("operation failed");
    const rollback = new Error("rollback failed");
    const release = new Error("release failed");
    const stop = new Error("shutdown failed");
    const h = lockRaceCleanupHarness({ ROLLBACK: rollback, release, stop });
    const result = withLockRaceTransaction(h.connect, h.stop, () => Promise.reject(primary));
    await expect(result).rejects.toMatchObject({
      cause: primary,
      errors: [primary, rollback, release, stop],
    });
    await expect(result).rejects.toBeInstanceOf(AggregateError);
    expect(h.calls).toEqual(["CONNECT", "BEGIN", "ROLLBACK", "DISCARD", "STOP"]);
    expect(h.transaction.release).toHaveBeenCalledWith(true);
  });

  it.each(["release", "stop"])("reports a cleanup-only %s failure", async (stage) => {
    const failure = new Error(stage);
    const h = lockRaceCleanupHarness({ [stage]: failure });
    await expect(
      withLockRaceTransaction(h.connect, h.stop, async (_transaction, commit) => {
        await commit();
      }),
    ).rejects.toBe(failure);
    expect(h.calls).toEqual(["CONNECT", "BEGIN", "COMMIT", "RELEASE", "STOP"]);
  });

  it("does not duplicate an error raised by both operation and cleanup", async () => {
    const failure = new Error("shared failure");
    const h = lockRaceCleanupHarness({ stop: failure });
    await expect(
      withLockRaceTransaction(h.connect, h.stop, () => Promise.reject(failure)),
    ).rejects.toBe(failure);
    expect(h.calls).toEqual(["CONNECT", "BEGIN", "ROLLBACK", "RELEASE", "STOP"]);
  });
});

describe("Day 31 order persistence against PostgreSQL", () => {
  let testDatabase: IsolatedTestDatabase;
  let accountId: string;
  let secondAccountId: string;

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
    await seedVerifiedCalendarFixture(testDatabase, NOW);
    const userId = randomUUID();
    accountId = randomUUID();
    secondAccountId = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO users
         (id, display_number, email_normalized, email_original, status, created_at, updated_at)
       VALUES ($1, 310001, 'orders@example.test', 'orders@example.test', 'ACTIVE', $2, $2)`,
      [userId, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO trading_accounts
         (id, user_id, public_account_id, purpose, currency, starting_balance, balance,
          equity_snapshot, floating_pnl_snapshot, realized_pnl_snapshot, used_margin_snapshot,
          status, rule_snapshot, rule_snapshot_version, created_at, updated_at, activated_at, version)
       VALUES
         ($1, $3, 'PF-D31-ONE', 'CHALLENGE', 'USD', '100000', '100000', '100000', '0', '0',
          '0', 'ACTIVE', '{"dailyLossPercent":"5"}'::jsonb, 1, $4, $4, $4, 0),
         ($2, $3, 'PF-D31-TWO', 'CHALLENGE', 'USD', '100000', '100000', '100000', '0', '0',
          '0', 'ACTIVE', '{"dailyLossPercent":"5"}'::jsonb, 1, $4, $4, $4, 0)`,
      [accountId, secondAccountId, userId, NOW],
    );
    for (const id of [accountId, secondAccountId]) {
      await testDatabase.client.query(
        `INSERT INTO daily_risk_states
           (id, trading_account_id, broker_trading_day, reference_balance, reference_equity,
            daily_reference, daily_floor, reference_source, captured_at, rule_snapshot_version)
         VALUES ($1, $2, '2026-09-07', '100000', '100000', '100000', '95000',
                 'STARTING_BALANCE', $3, 1)`,
        [randomUUID(), id, NOW],
      );
      await testDatabase.client.query(
        `INSERT INTO drawdown_states
           (trading_account_id, drawdown_type, highest_balance, reference_balance,
            current_floor, rule_percent, updated_at, version)
         VALUES ($1, 'TRAILING_BALANCE', '100000', NULL, '90000', '10', $2, 0)`,
        [id, NOW],
      );
    }
    await seedWeeklyTradingFixture(testDatabase, accountId, NOW);
    await seedWeeklyTradingFixture(testDatabase, secondAccountId, NOW);
  });

  afterAll(async () => {
    if (testDatabase !== undefined) {
      await testDatabase.close();
      await testDatabase.destroy();
    }
  }, 30_000);

  async function startedService() {
    const runtime = new EngineRuntime(
      `orders-${randomUUID()}`,
      new PostgresEngineHydrationRepository(testDatabase.client),
      new PostgresSingleEngineOwnership(testDatabase.client),
      readyMarketData(),

      { now: () => new Date(NOW) },
    );
    try {
      await runtime.start();
      const service = new OrderService({
        runtime,
        persistence: new PostgresOrderPersistence(testDatabase.client),
        marketData: { requireTradableQuote: (symbol) => ({ symbol }) },
        symbolRegistry: createLaunchSymbolRegistry(),
        clock: new FixedClock(),
        createId: randomUUID,
      });
      return { runtime, service };
    } catch (error: unknown) {
      await runtime.stop();
      throw error;
    }
  }

  function productionMarketData() {
    const registry = createLaunchSymbolRegistry();
    const provider = new MockMarketDataProvider();
    const clock = new FixedClock();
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
    });
    return { registry, provider, clock, marketData };
  }

  async function startedProductionService(instanceId: string) {
    const market = productionMarketData();
    const runtime = new EngineRuntime(
      instanceId,
      new PostgresEngineHydrationRepository(testDatabase.client),
      new PostgresSingleEngineOwnership(testDatabase.client),
      market.marketData,

      { now: () => new Date(NOW) },
    );
    try {
      await runtime.start();
      await market.provider.emitTick({
        symbol: "NAS100",
        rawSymbol: "NAS100",
        bid: "20000",
        ask: "20000.1",
        providerTimestamp: NOW.toISOString(),
        receivedTimestamp: NOW.toISOString(),
      });
      await new Promise<void>((resolve) => queueMicrotask(resolve));
      await runtime.refreshReadiness();
      const service = new OrderService({
        runtime,
        persistence: new PostgresOrderPersistence(testDatabase.client),
        marketData: market.marketData,
        symbolRegistry: market.registry,
        clock: market.clock,
        createId: randomUUID,
      });
      return { ...market, runtime, service };
    } catch (error: unknown) {
      await runtime.stop();
      throw error;
    }
  }

  it("persists MARKET, LIMIT and STOP in canonical initial states without executions or positions", async () => {
    const { runtime, service } = await startedService();
    try {
      const marketBuy = await service.place(
        command(accountId, { clientCommandId: "market-buy", side: "BUY" }),
      );
      const marketSell = await service.place(
        command(accountId, { clientCommandId: "market-sell", side: "SELL" }),
      );
      const limit = await service.place(
        command(accountId, {
          clientCommandId: "limit",
          orderType: "LIMIT",
          requestedPrice: "19950.25",
        }),
      );
      const stop = await service.place(
        command(accountId, {
          clientCommandId: "stop",
          orderType: "STOP",
          requestedPrice: "20100.5",
        }),
      );

      expect([marketBuy.status, marketSell.status]).toEqual(["ACCEPTED", "ACCEPTED"]);
      expect([limit.status, stop.status]).toEqual(["PENDING", "PENDING"]);
      const rows = await testDatabase.client.query<{
        client_command_id: string;
        requested_price: string | null;
        status: string;
      }>(
        `SELECT client_command_id, requested_price, status
           FROM orders
          WHERE trading_account_id = $1
          ORDER BY client_command_id`,
        [accountId],
      );
      expect(rows.rows).toEqual([
        { client_command_id: "limit", requested_price: "19950.25000000", status: "PENDING" },
        { client_command_id: "market-buy", requested_price: null, status: "ACCEPTED" },
        { client_command_id: "market-sell", requested_price: null, status: "ACCEPTED" },
        { client_command_id: "stop", requested_price: "20100.50000000", status: "PENDING" },
      ]);
      const counts = await testDatabase.client.query<{
        positions: string;
        executions: string;
      }>(
        `SELECT (SELECT COUNT(*) FROM positions)::text AS positions,
                (SELECT COUNT(*) FROM trade_executions)::text AS executions`,
        [],
      );
      expect(counts.rows[0]).toEqual({ positions: "0", executions: "0" });
    } finally {
      await runtime.stop();
    }
  });

  it.each(["PAYOUT_ACTIVE", "CHALLENGE_ADMIN_REVIEW"] as const)(
    "rejects an immediate new order once the durable %s lock wins the account-row race",
    async (lockReason) => {
      const { runtime, service } = await startedService();
      await withLockRaceTransaction(
        () => testDatabase.client.pool.connect(),
        () => runtime.stop(),
        async (transaction, commit) => {
          await transaction.query(
            `UPDATE trading_accounts
              SET status='LOCKED',lock_reason=$2,version=version+1,updated_at=$3
            WHERE id=$1 AND status='ACTIVE'`,
            [accountId, lockReason, NOW],
          );
          const attemptedOrder = service.place(
            command(accountId, { clientCommandId: `lock-race-${lockReason}` }),
          );
          // Observe immediately, including if COMMIT fails; retain the original promise for assertions.
          void attemptedOrder.catch(() => undefined);
          await commit();

          await expect(attemptedOrder).rejects.toMatchObject({ code: "ACCOUNT_LOCKED" });
          const count = await testDatabase.client.query<{ count: string }>(
            "SELECT COUNT(*)::text AS count FROM orders WHERE trading_account_id=$1",
            [accountId],
          );
          expect(count.rows[0]?.count).toBe("0");
          expect(runtime.hotState?.requireAccount(accountId).status).toBe("ACTIVE");
        },
      );
    },
  );

  it("blocks stale pre-payout hot state until the post-payout account is rehydrated", async () => {
    await queryBalanceFixture(
      testDatabase,
      accountId,
      `UPDATE trading_accounts
          SET balance='100500',equity_snapshot='100500'
        WHERE id=$1`,
      [accountId],
    );
    const { runtime, service } = await startedService();
    try {
      expect(runtime.hotState?.requireAccount(accountId).balance).toBe("100500.00000000");
      await queryBalanceFixture(
        testDatabase,
        accountId,
        `UPDATE trading_accounts
            SET balance='100000',equity_snapshot='100000',status='ACTIVE',lock_reason=NULL,
                version=version+2,updated_at=$2
          WHERE id=$1`,
        [accountId, NOW],
      );

      await expect(
        service.place(command(accountId, { clientCommandId: "stale-after-payout" })),
      ).rejects.toMatchObject({ code: "ENGINE_UNAVAILABLE" });
      expect(runtime.hotState?.requireAccount(accountId).balance).toBe("100500.00000000");

      const authoritative = await new PostgresEngineHydrationRepository(
        testDatabase.client,
      ).loadAccount(accountId);
      if (authoritative === null) throw new Error("Post-payout account was not hydratable");
      await expect(runtime.synchronizeHydratedAccount(authoritative)).resolves.toBe(true);
      expect(runtime.hotState?.requireAccount(accountId)).toMatchObject({
        balance: "100000.00000000",
        equitySnapshot: "100000.00000000",
        status: "ACTIVE",
        version: 2n,
      });
      await expect(
        service.place(command(accountId, { clientCommandId: "fresh-after-payout" })),
      ).resolves.toMatchObject({ status: "ACCEPTED" });
    } finally {
      await runtime.stop();
    }
  });

  it("hydrates a durable review lock after an Engine restart", async () => {
    const initial = await startedService();
    await initial.runtime.stop();
    await testDatabase.client.query(
      `UPDATE trading_accounts
          SET status='LOCKED',lock_reason='CHALLENGE_ADMIN_REVIEW',version=version+1,updated_at=$2
        WHERE id=$1`,
      [accountId, NOW],
    );

    const restarted = await startedService();
    try {
      expect(restarted.runtime.hotState?.requireAccount(accountId)).toMatchObject({
        status: "LOCKED",
        version: 1n,
      });
      await expect(
        restarted.service.place(command(accountId, { clientCommandId: "restart-locked" })),
      ).rejects.toMatchObject({ code: "ACCOUNT_LOCKED" });
    } finally {
      await restarted.runtime.stop();
    }
  });

  it("replays an identical concurrent command once and rejects conflicting payload reuse", async () => {
    const { runtime, service } = await startedService();
    try {
      const repeated = command(accountId, {
        clientCommandId: "same-command",
        orderType: "LIMIT",
        requestedPrice: "19900",
      });
      const [first, second] = await Promise.all([service.place(repeated), service.place(repeated)]);
      expect(second.id).toBe(first.id);
      const count = await testDatabase.client.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM orders
          WHERE trading_account_id = $1 AND client_command_id = $2`,
        [accountId, repeated.clientCommandId],
      );
      expect(count.rows[0]?.count).toBe("1");

      try {
        await service.place({ ...repeated, requestedVolume: "2" });
        expect.fail("conflicting command reuse must fail");
      } catch (error: unknown) {
        expect(error).toBeInstanceOf(OrderCommandError);
        expect((error as OrderCommandError).code).toBe("IDEMPOTENCY_KEY_CONFLICT");
      }
    } finally {
      await runtime.stop();
    }
  });

  it("replays a durable pending order through the runtime serializer after the feed becomes unavailable", async () => {
    const started = await startedProductionService(`orders-stale-replay-${randomUUID()}`);
    const original = command(accountId, {
      clientCommandId: "stale-pending-replay",
      orderType: "STOP",
      requestedPrice: "20500",
      requestedVolume: "1.0",
    });
    try {
      const first = await started.service.place(original);
      expect(first.status).toBe("PENDING");
      expect(started.runtime.status()).toMatchObject({ phase: "READY", ready: true });
      started.provider.simulateRecovering();
      expect(await started.runtime.refreshReadiness()).toMatchObject({
        phase: "WAITING_FOR_MARKET_DATA",
        ready: false,
      });

      await expect(
        started.service.place({ ...original, requestedVolume: "1.000" }),
      ).resolves.toMatchObject({ id: first.id, status: "PENDING" });
      await expect(
        started.service.place({ ...original, requestedVolume: "2" }),
      ).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_CONFLICT" });
      await expect(
        started.service.place({ ...original, clientCommandId: "new-during-recovery" }),
      ).rejects.toMatchObject({ code: "ENGINE_UNAVAILABLE" });

      const count = await testDatabase.client.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count
           FROM orders
          WHERE trading_account_id = $1`,
        [accountId],
      );
      expect(count.rows[0]?.count).toBe("1");
    } finally {
      await started.runtime.stop();
    }
  });

  it("replays a durable LIMIT order after its required quote becomes stale", async () => {
    const started = await startedProductionService(`orders-stale-limit-${randomUUID()}`);
    const original = command(accountId, {
      clientCommandId: "stale-limit-replay",
      orderType: "LIMIT",
      requestedPrice: "19900",
      requestedVolume: "1.0",
    });
    try {
      const first = await started.service.place(original);
      expect(first.status).toBe("PENDING");
      started.clock.advance(30_001);
      // A stale instrument quote is symbol-scoped: shared authority stays ready, new work in
      // that instrument is refused, and the exact durable replay is still served.
      expect(await started.runtime.refreshReadiness()).toMatchObject({
        phase: "READY",
        ready: true,
      });
      expect(started.marketData.symbolAvailability("NAS100")).toBe("QUOTE_STALE");
      await expect(
        started.service.place({ ...original, clientCommandId: "stale-limit-new" }),
      ).rejects.toMatchObject({ code: "FEED_UNAVAILABLE" });

      await expect(
        started.service.place({ ...original, requestedVolume: "1.000" }),
      ).resolves.toMatchObject({ id: first.id, status: "PENDING" });
      const count = await testDatabase.client.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count
           FROM orders
          WHERE trading_account_id = $1 AND client_command_id = $2`,
        [accountId, original.clientCommandId],
      );
      expect(count.rows[0]?.count).toBe("1");
    } finally {
      await started.runtime.stop();
    }
  });

  it("uses the database unique constraint as final protection for a repository race", async () => {
    const persistence = new PostgresOrderPersistence(testDatabase.client);
    const repeated = command(accountId, {
      clientCommandId: "repository-race",
      orderType: "STOP",
      requestedPrice: "20500",
    });
    const input = {
      command: {
        ...repeated,
        requestedPrice: "20500",
        stopLoss: null,
        takeProfit: null,
      },
      expectedAccountVersion: 0n,
      status: "PENDING" as const,
      createdAt: NOW,
    };
    const [first, second] = await Promise.all([
      persistence.createOrReplay({ ...input, id: randomUUID() }),
      persistence.createOrReplay({ ...input, id: randomUUID() }),
    ]);
    expect([first.outcome, second.outcome].sort()).toEqual(["CREATED", "REPLAY"]);
    expect(first.order.id).toBe(second.order.id);
  });

  it("persists idempotent cancellation with one version advance", async () => {
    const { runtime, service } = await startedService();
    try {
      const pending = await service.place(
        command(accountId, {
          clientCommandId: "cancel-me",
          orderType: "LIMIT",
          requestedPrice: "19000",
        }),
      );
      const first = await service.cancel({ accountId, orderId: pending.id });
      const replay = await service.cancel({ accountId, orderId: pending.id });
      expect(first).toMatchObject({ status: "CANCELLED", version: 1n, cancelledAt: NOW });
      expect(replay).toMatchObject({ status: "CANCELLED", version: 1n, cancelledAt: NOW });
      const stored = await testDatabase.client.query<{
        status: string;
        version: string;
        cancelled_at: Date | null;
      }>(`SELECT status, version, cancelled_at FROM orders WHERE id = $1`, [pending.id]);
      expect(stored.rows[0]).toEqual({ status: "CANCELLED", version: "1", cancelled_at: NOW });
      expect(runtime.hotState?.pendingOrderCount).toBe(0);
    } finally {
      await runtime.stop();
    }
  });

  it("durably triggers a pending order once with one version advance", async () => {
    const persistence = new PostgresOrderPersistence(testDatabase.client);
    const created = await persistence.createOrReplay({
      id: randomUUID(),
      command: {
        accountId,
        clientCommandId: "trigger-once",
        orderType: "STOP",
        side: "BUY",
        symbol: "NAS100",
        requestedVolume: "1",
        requestedPrice: "20500",
        stopLoss: null,
        takeProfit: null,
      },
      expectedAccountVersion: 0n,
      status: "PENDING",
      createdAt: NOW,
    });
    const input = {
      accountId,
      orderId: created.order.id,
      expectedVersion: 0n,
      expectedAccountVersion: 0n,
      triggeredAt: NOW,
    };
    await expect(persistence.triggerPending(input)).resolves.toMatchObject({
      outcome: "TRIGGERED",
      order: { status: "TRIGGERED", triggeredAt: NOW, version: 1n },
    });
    await expect(persistence.triggerPending(input)).resolves.toMatchObject({
      outcome: "ALREADY_TRIGGERED",
      order: { status: "TRIGGERED", triggeredAt: NOW, version: 1n },
    });
    const stored = await testDatabase.client.query<{
      status: string;
      version: string;
      triggered_at: Date | null;
    }>(`SELECT status, version, triggered_at FROM orders WHERE id = $1`, [created.order.id]);
    expect(stored.rows[0]).toEqual({ status: "TRIGGERED", version: "1", triggered_at: NOW });
  });

  it("resolves a concurrent cancel-versus-trigger race to one durable state", async () => {
    const persistence = new PostgresOrderPersistence(testDatabase.client);
    const created = await persistence.createOrReplay({
      id: randomUUID(),
      command: {
        accountId,
        clientCommandId: "cancel-trigger-race",
        orderType: "LIMIT",
        side: "BUY",
        symbol: "NAS100",
        requestedVolume: "1",
        requestedPrice: "19000",
        stopLoss: null,
        takeProfit: null,
      },
      expectedAccountVersion: 0n,
      status: "PENDING",
      createdAt: NOW,
    });
    const [triggered, cancelled] = await Promise.all([
      persistence.triggerPending({
        accountId,
        orderId: created.order.id,
        expectedVersion: 0n,
        expectedAccountVersion: 0n,
        triggeredAt: NOW,
      }),
      persistence.cancelPending(accountId, created.order.id, NOW),
    ]);
    const successfulTransitions = [triggered.outcome, cancelled.outcome].filter(
      (outcome) => outcome === "TRIGGERED" || outcome === "CANCELLED",
    );
    expect(successfulTransitions).toHaveLength(1);
    const stored = await testDatabase.client.query<{
      status: "TRIGGERED" | "CANCELLED";
      version: string;
      triggered_at: Date | null;
      cancelled_at: Date | null;
    }>(`SELECT status, version, triggered_at, cancelled_at FROM orders WHERE id = $1`, [
      created.order.id,
    ]);
    expect(stored.rows[0]?.version).toBe("1");
    expect(
      [stored.rows[0]?.triggered_at, stored.rows[0]?.cancelled_at].filter(Boolean),
    ).toHaveLength(1);
    expect(stored.rows[0]?.status).toBe(
      triggered.outcome === "TRIGGERED" ? "TRIGGERED" : "CANCELLED",
    );
  });

  it("rolls back a failed insert without leaving an order row", async () => {
    const persistence = new PostgresOrderPersistence(testDatabase.client);
    await expect(
      persistence.createOrReplay({
        id: randomUUID(),
        command: {
          accountId: randomUUID(),
          clientCommandId: "missing-account",
          orderType: "MARKET",
          side: "BUY",
          symbol: "NAS100",
          requestedVolume: "1",
          requestedPrice: null,
          stopLoss: null,
          takeProfit: null,
        },
        expectedAccountVersion: 0n,
        status: "ACCEPTED",
        createdAt: NOW,
      }),
    ).rejects.toMatchObject({ name: "OrderPersistenceFailure" });
    const count = await testDatabase.client.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM orders`,
      [],
    );
    expect(count.rows[0]?.count).toBe("0");
  });

  it("restarts from a durable pending order and waits for its current-feed quote", async () => {
    const initial = await startedService();
    const pending = await (async () => {
      try {
        return await initial.service.place(
          command(accountId, {
            clientCommandId: "restart-pending",
            orderType: "STOP",
            symbol: "NAS100",
            requestedPrice: "20500",
          }),
        );
      } finally {
        await initial.runtime.stop();
      }
    })();

    const registry = createLaunchSymbolRegistry();
    const provider = new MockMarketDataProvider();
    const clock = new FixedClock();
    const quoteStore = new QuoteStore({
      canonicalSymbols: registry.entries.map((entry) => entry.canonicalSymbol),
      staleAfterMillisecondsBySymbol: Object.fromEntries(
        registry.entries.map((entry) => [entry.canonicalSymbol, 30_000]),
      ),
      futureToleranceMilliseconds: 5_000,
      maximumSpreadBasisPoints: "100",
      maximumJumpBasisPoints: "1000",
    });
    const marketData = new EngineMarketData({
      provider,
      registry,
      configuredCanonicalSymbols: registry.entries.map((entry) => entry.canonicalSymbol),
      quoteStore,
      clock,
      initialRetryMilliseconds: 1_000,
      maximumRetryMilliseconds: 30_000,
    });
    const restarted = new EngineRuntime(
      "orders-restart",
      new PostgresEngineHydrationRepository(testDatabase.client),
      new PostgresSingleEngineOwnership(testDatabase.client),
      marketData,

      { now: () => new Date(NOW) },
    );
    try {
      // Shared authority is ready at startup; the pending order still waits for its own
      // current-feed quote.
      expect(await restarted.start()).toMatchObject({
        phase: "READY",
        ready: true,
        pendingOrderCount: 1,
      });
      expect(marketData.symbolAvailability("NAS100")).toBe("CURRENT_FEED_QUOTE_MISSING");
      expect(restarted.hotState?.getPendingOrder(pending.id)).toMatchObject({
        symbol: "NAS100",
        orderType: "STOP",
      });
      expect(restarted.hotState?.pendingOrdersForSymbol("NAS100")).toHaveLength(1);
      expect(marketData.status().requiredSymbols).toEqual(["NAS100"]);

      await provider.emitTick({
        symbol: "NAS100",
        rawSymbol: "NAS100",
        bid: "20000",
        ask: "20000.1",
        providerTimestamp: NOW.toISOString(),
        receivedTimestamp: NOW.toISOString(),
      });
      await new Promise<void>((resolve) => queueMicrotask(resolve));
      expect(marketData.reconcile()).toBe(true);
      expect(await restarted.refreshReadiness()).toMatchObject({ phase: "READY", ready: true });
      const counts = await testDatabase.client.query<{
        positions: string;
        executions: string;
      }>(
        `SELECT (SELECT COUNT(*) FROM positions)::text AS positions,
                (SELECT COUNT(*) FROM trade_executions)::text AS executions`,
        [],
      );
      expect(counts.rows[0]).toEqual({ positions: "0", executions: "0" });
    } finally {
      await restarted.stop();
    }
  });

  it("restarts with an outstanding accepted MARKET intent without executing it", async () => {
    const original = command(accountId, {
      clientCommandId: "restart-accepted-market",
      orderType: "MARKET",
      symbol: "NAS100",
      requestedVolume: "1.0",
    });
    const initial = await startedProductionService(`orders-accepted-initial-${randomUUID()}`);
    const accepted = await (async () => {
      try {
        const result = await initial.service.place(original);
        expect(result.status).toBe("ACCEPTED");
        expect(initial.runtime.hotState?.getAcceptedOrder(result.id)).toMatchObject({
          symbol: "NAS100",
          orderType: "MARKET",
        });
        return result;
      } finally {
        await initial.runtime.stop();
      }
    })();

    const market = productionMarketData();
    const restarted = new EngineRuntime(
      `orders-accepted-restart-${randomUUID()}`,
      new PostgresEngineHydrationRepository(testDatabase.client),
      new PostgresSingleEngineOwnership(testDatabase.client),
      market.marketData,

      { now: () => new Date(NOW) },
    );
    try {
      expect(await restarted.start()).toMatchObject({
        phase: "READY",
        ready: true,
        pendingOrderCount: 0,
        acceptedOrderCount: 1,
      });
      expect(market.marketData.symbolAvailability("NAS100")).toBe("CURRENT_FEED_QUOTE_MISSING");
      expect(restarted.hotState?.pendingOrdersForSymbol("NAS100")).toEqual([]);
      expect(restarted.hotState?.getAcceptedOrder(accepted.id)).toMatchObject({
        symbol: "NAS100",
        orderType: "MARKET",
      });
      expect(restarted.hotState?.acceptedOrdersForAccount(accountId)).toHaveLength(1);
      expect(restarted.hotState?.acceptedOrdersForSymbol("NAS100")).toHaveLength(1);
      expect(restarted.hotState?.outstandingAcceptedOrders()).toHaveLength(1);
      expect(market.marketData.status().requiredSymbols).toEqual(["NAS100"]);

      const beforeQuote = await testDatabase.client.query<{
        positions: string;
        executions: string;
      }>(
        `SELECT (SELECT COUNT(*) FROM positions)::text AS positions,
                (SELECT COUNT(*) FROM trade_executions)::text AS executions`,
        [],
      );
      expect(beforeQuote.rows[0]).toEqual({ positions: "0", executions: "0" });

      await market.provider.emitTick({
        symbol: "NAS100",
        rawSymbol: "NAS100",
        bid: "20000",
        ask: "20000.1",
        providerTimestamp: NOW.toISOString(),
        receivedTimestamp: NOW.toISOString(),
      });
      await new Promise<void>((resolve) => queueMicrotask(resolve));
      expect(await restarted.refreshReadiness()).toMatchObject({ phase: "READY", ready: true });
      expect(restarted.hotState?.getAcceptedOrder(accepted.id)).toBeDefined();

      const restartedService = new OrderService({
        runtime: restarted,
        persistence: new PostgresOrderPersistence(testDatabase.client),
        marketData: market.marketData,
        symbolRegistry: market.registry,
        clock: market.clock,
        createId: randomUUID,
      });
      await expect(restartedService.place(original)).resolves.toMatchObject({ id: accepted.id });
      const afterReplay = await testDatabase.client.query<{
        orders: string;
        positions: string;
        executions: string;
      }>(
        `SELECT (SELECT COUNT(*) FROM orders WHERE trading_account_id = $1)::text AS orders,
                (SELECT COUNT(*) FROM positions)::text AS positions,
                (SELECT COUNT(*) FROM trade_executions)::text AS executions`,
        [accountId],
      );
      expect(afterReplay.rows[0]).toEqual({ orders: "1", positions: "0", executions: "0" });
      expect(restarted.hotState?.getAcceptedOrder(accepted.id)).toBeDefined();
    } finally {
      await restarted.stop();
    }
  });

  it("atomically cancels every outstanding order for a terminal breach", async () => {
    const ids = {
      pending: randomUUID(),
      accepted: randomUUID(),
      triggered: randomUUID(),
      filled: randomUUID(),
      otherAccount: randomUUID(),
    };
    for (const [status, id] of [
      ["PENDING", ids.pending],
      ["ACCEPTED", ids.accepted],
      ["TRIGGERED", ids.triggered],
      ["FILLED", ids.filled],
    ] as const) {
      await testDatabase.client.query(
        `INSERT INTO orders
           (id,trading_account_id,client_command_id,order_type,side,symbol,requested_volume,
            requested_price,status,created_at,version)
         VALUES ($1,$2,$3,'LIMIT','BUY','NAS100','1','19900',$4,$5,0)`,
        [id, accountId, randomUUID(), status, NOW],
      );
    }
    await testDatabase.client.query(
      `INSERT INTO orders
         (id,trading_account_id,client_command_id,order_type,side,symbol,requested_volume,
          requested_price,status,created_at,version)
       VALUES ($1,$2,$3,'LIMIT','BUY','NAS100','1','19900','PENDING',$4,0)`,
      [ids.otherAccount, secondAccountId, randomUUID(), NOW],
    );

    const cancelledAt = new Date("2026-09-07T12:01:00.000Z");
    const persistence = new PostgresOrderPersistence(testDatabase.client);
    await expect(
      persistence.cancelOutstandingForTerminalBreach(accountId, cancelledAt),
    ).resolves.toEqual(
      [
        { id: ids.accepted, previousStatus: "ACCEPTED" },
        { id: ids.pending, previousStatus: "PENDING" },
        { id: ids.triggered, previousStatus: "TRIGGERED" },
      ].sort((left, right) => left.id.localeCompare(right.id)),
    );
    await expect(
      persistence.cancelOutstandingForTerminalBreach(accountId, cancelledAt),
    ).resolves.toEqual([]);

    const state = await testDatabase.client.query<
      { id: string; status: string; cancelled_at: Date | null; version: string } & Record<
        string,
        unknown
      >
    >(
      `SELECT id,status,cancelled_at,version::text FROM orders
        WHERE id=ANY($1::uuid[]) ORDER BY id`,
      [Object.values(ids)],
    );
    expect(state.rows).toEqual(
      [
        { id: ids.pending, status: "CANCELLED", cancelled_at: cancelledAt, version: "1" },
        { id: ids.accepted, status: "CANCELLED", cancelled_at: cancelledAt, version: "1" },
        { id: ids.triggered, status: "CANCELLED", cancelled_at: cancelledAt, version: "1" },
        { id: ids.filled, status: "FILLED", cancelled_at: null, version: "0" },
        { id: ids.otherAccount, status: "PENDING", cancelled_at: null, version: "0" },
      ].sort((left, right) => left.id.localeCompare(right.id)),
    );
  });
  async function activeChallengeAttempt() {
    const existing = (
      await testDatabase.client.query<{ id: string }>(
        "UPDATE challenge_phase_attempts SET status='ACTIVE' WHERE trading_account_id=$1 RETURNING id",
        [accountId],
      )
    ).rows[0];
    if (existing) return existing.id;
    const owner = await testDatabase.client.query<{ user_id: string }>(
      "SELECT user_id FROM trading_accounts WHERE id=$1",
      [accountId],
    );
    const userId = owner.rows[0]!.user_id;
    const productId = randomUUID();
    const purchaseId = randomUUID();
    const challengeId = randomUUID();
    const phaseId = randomUUID();
    const attemptId = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO challenge_products
         (id,product_version,challenge_type,account_size,base_price,currency,status,created_at,updated_at)
       VALUES ($1,1,'ONE_STEP',100000,200,'USD','ACTIVE',$2,$2)`,
      [productId, NOW],
    );
    const checkoutId = await insertChallengeCheckoutFixture(testDatabase, {
      userId,
      challengeProductId: productId,
      productSnapshot: {},
      unitBaseAmount: "200",
      unitFinalAmount: "200",
      createdAt: NOW,
    });
    await testDatabase.client.query(
      `INSERT INTO challenge_orders
         (id,public_order_id,checkout_id,user_id,challenge_product_id,product_snapshot,
          base_amount,final_amount,currency,code_application_type,status,created_at,updated_at)
       VALUES ($1,$6,$2,$3,$4,'{}',200,200,'USD','NONE','COMPLETED',$5,$5)`,
      [purchaseId, checkoutId, userId, productId, NOW, purchaseId],
    );
    await testDatabase.client.query(
      `INSERT INTO challenges
         (id,user_id,challenge_order_id,challenge_type,original_account_size,product_version,
          current_phase_number,status,created_at)
       VALUES ($1,$2,$3,'ONE_STEP',100000,1,1,'ACTIVE',$4)`,
      [challengeId, userId, purchaseId, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO challenge_phases
         (id,challenge_id,phase_number,rule_snapshot,profit_target_pct,status,created_at)
       VALUES ($1,$2,1,'{}',12,'ACTIVE',$3)`,
      [phaseId, challengeId, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO challenge_phase_attempts
         (id,challenge_phase_id,attempt_number,trading_account_id,public_account_id,
          base_public_number,status,created_at)
       VALUES ($1,$2,1,$3,'PF-D31-ONE',310001,'ACTIVE',$4)`,
      [attemptId, phaseId, accountId, NOW],
    );
    return attemptId;
  }

  async function pendingOrder() {
    const result = await new PostgresOrderPersistence(testDatabase.client).createOrReplay({
      id: randomUUID(),
      command: {
        accountId,
        clientCommandId: randomUUID(),
        orderType: "LIMIT",
        side: "BUY",
        symbol: "NAS100",
        requestedVolume: "1",
        requestedPrice: "19000",
        stopLoss: null,
        takeProfit: null,
      },
      expectedAccountVersion: 0n,
      status: "PENDING",
      createdAt: NOW,
    });
    return result.order;
  }

  async function terminalizationEvents() {
    return (
      await testDatabase.client.query<{
        aggregate_type: string;
        aggregate_id: string;
        payload: Record<string, unknown>;
        created_at: Date;
        available_at: Date;
      }>(
        `SELECT aggregate_type,aggregate_id,payload,created_at,available_at FROM outbox_messages
          WHERE event_type='ChallengeOrderTerminalized'`,
        [],
      )
    ).rows;
  }

  it("P0-004C cancels the last challenge order and atomically emits provenance once", async () => {
    const attemptId = await activeChallengeAttempt();
    const pending = await pendingOrder();
    const persistence = new PostgresOrderPersistence(testDatabase.client);
    await expect(persistence.cancelPending(accountId, pending.id, NOW)).resolves.toMatchObject({
      outcome: "CANCELLED",
      order: { status: "CANCELLED", cancelledAt: NOW, version: 1n },
    });
    await expect(
      persistence.cancelPending(accountId, pending.id, new Date(NOW.getTime() + 1_000)),
    ).resolves.toMatchObject({ outcome: "ALREADY_CANCELLED", order: { version: 1n } });
    const stored = await testDatabase.client.query<{
      status: string;
      version: string;
      cancelled_at: Date;
    }>("SELECT status,version::text,cancelled_at FROM orders WHERE id=$1", [pending.id]);
    expect(stored.rows[0]).toEqual({ status: "CANCELLED", version: "1", cancelled_at: NOW });
    expect(await terminalizationEvents()).toEqual([
      {
        aggregate_type: "ChallengePhaseAttempt",
        aggregate_id: attemptId,
        payload: {
          attemptId,
          tradingAccountId: accountId,
          orderId: pending.id,
          terminalStatus: "CANCELLED",
          occurredAt: NOW.toISOString(),
        },
        created_at: NOW,
        available_at: NOW,
      },
    ]);
  });

  it.each(["PENDING", "ACCEPTED", "TRIGGERED"])(
    "P0-004C does not emit while another %s order remains",
    async (status) => {
      await activeChallengeAttempt();
      const first = await pendingOrder();
      const blocker = await pendingOrder();
      await testDatabase.client.query("UPDATE orders SET status=$2 WHERE id=$1", [
        blocker.id,
        status,
      ]);
      await expect(
        new PostgresOrderPersistence(testDatabase.client).cancelPending(accountId, first.id, NOW),
      ).resolves.toMatchObject({ outcome: "CANCELLED" });
      expect(await terminalizationEvents()).toEqual([]);
    },
  );

  it.each(["FUNDED", "COMPETITION"])(
    "P0-004C preserves %s cancellation without a challenge event",
    async (purpose) => {
      if (purpose === "FUNDED")
        await promoteWeeklyTradingFixtureToFunded(testDatabase, accountId, NOW);
      else
        await testDatabase.client.query("UPDATE trading_accounts SET purpose=$2 WHERE id=$1", [
          accountId,
          purpose,
        ]);
      const pending = await pendingOrder();
      await expect(
        new PostgresOrderPersistence(testDatabase.client).cancelPending(accountId, pending.id, NOW),
      ).resolves.toMatchObject({ outcome: "CANCELLED" });
      expect(await terminalizationEvents()).toEqual([]);
    },
  );

  it("P0-004C preserves cancellation when no challenge attempt exists", async () => {
    const pending = await pendingOrder();
    await expect(
      new PostgresOrderPersistence(testDatabase.client).cancelPending(accountId, pending.id, NOW),
    ).resolves.toMatchObject({ outcome: "CANCELLED" });
    expect(await terminalizationEvents()).toEqual([]);
  });

  it.each(["attempt", "account"])(
    "P0-004C does not emit when the %s is no longer ACTIVE",
    async (authority) => {
      const attemptId = await activeChallengeAttempt();
      const pending = await pendingOrder();
      if (authority === "attempt") {
        await testDatabase.client.query(
          "UPDATE challenge_phase_attempts SET status='FAILED' WHERE id=$1",
          [attemptId],
        );
      } else {
        await testDatabase.client.query("UPDATE trading_accounts SET status='LOCKED' WHERE id=$1", [
          accountId,
        ]);
      }
      await expect(
        new PostgresOrderPersistence(testDatabase.client).cancelPending(accountId, pending.id, NOW),
      ).resolves.toMatchObject({ outcome: "CANCELLED" });
      expect(await terminalizationEvents()).toEqual([]);
    },
  );

  it("P0-004C serializes simultaneous cancellations of the final two orders", async () => {
    await activeChallengeAttempt();
    const first = await pendingOrder();
    const second = await pendingOrder();
    const persistence = new PostgresOrderPersistence(testDatabase.client);
    const results = await Promise.all([
      persistence.cancelPending(accountId, first.id, NOW),
      persistence.cancelPending(accountId, second.id, NOW),
    ]);
    expect(results.map((result) => result.outcome)).toEqual(["CANCELLED", "CANCELLED"]);
    expect(await terminalizationEvents()).toHaveLength(1);
  });

  it("P0-004C emits once for concurrent duplicate cancellation commands", async () => {
    await activeChallengeAttempt();
    const pending = await pendingOrder();
    const persistence = new PostgresOrderPersistence(testDatabase.client);
    const results = await Promise.all([
      persistence.cancelPending(accountId, pending.id, NOW),
      persistence.cancelPending(accountId, pending.id, NOW),
    ]);
    expect(results.map((result) => result.outcome).sort()).toEqual([
      "ALREADY_CANCELLED",
      "CANCELLED",
    ]);
    expect(await terminalizationEvents()).toHaveLength(1);
  });

  it("P0-004C rolls cancellation back when outbox insertion fails", async () => {
    await activeChallengeAttempt();
    const pending = await pendingOrder();
    await testDatabase.client.query(
      `CREATE FUNCTION reject_order_terminalization_fixture() RETURNS trigger LANGUAGE plpgsql AS $$
         BEGIN IF NEW.event_type='ChallengeOrderTerminalized' THEN RAISE EXCEPTION 'forced outbox failure'; END IF; RETURN NEW; END $$;
       CREATE TRIGGER reject_order_terminalization_fixture BEFORE INSERT ON outbox_messages
         FOR EACH ROW EXECUTE FUNCTION reject_order_terminalization_fixture()`,
      [],
    );
    try {
      await expect(
        new PostgresOrderPersistence(testDatabase.client).cancelPending(accountId, pending.id, NOW),
      ).rejects.toMatchObject({ name: "OrderPersistenceFailure" });
      const stored = await testDatabase.client.query<{
        status: string;
        cancelled_at: Date | null;
        version: string;
      }>("SELECT status,cancelled_at,version::text FROM orders WHERE id=$1", [pending.id]);
      expect(stored.rows[0]).toEqual({ status: "PENDING", cancelled_at: null, version: "0" });
      expect(await terminalizationEvents()).toEqual([]);
    } finally {
      await testDatabase.client.query(
        "DROP TRIGGER reject_order_terminalization_fixture ON outbox_messages; DROP FUNCTION reject_order_terminalization_fixture()",
        [],
      );
    }
  });

  it("P0-004C preserves ownership validation without emitting an event", async () => {
    await activeChallengeAttempt();
    const pending = await pendingOrder();
    await expect(
      new PostgresOrderPersistence(testDatabase.client).cancelPending(
        secondAccountId,
        pending.id,
        NOW,
      ),
    ).resolves.toEqual({ outcome: "ACCOUNT_MISMATCH" });
    expect(await terminalizationEvents()).toEqual([]);
  });

  it("P0-004C does not emit from terminal breach mass cancellation", async () => {
    await activeChallengeAttempt();
    await pendingOrder();
    await new PostgresOrderPersistence(testDatabase.client).cancelOutstandingForTerminalBreach(
      accountId,
      NOW,
    );
    expect(await terminalizationEvents()).toEqual([]);
  });

  // PV-ROLLING-MODEL-002 Phase 3 (U3): lifecycle hooks of order placement and trigger.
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

  async function orderCount(): Promise<string> {
    const result = await testDatabase.client.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM orders",
      [],
    );
    return result.rows[0]!.count;
  }

  function placement(
    overrides: Partial<PlaceOrderCommand> = {},
    status: "ACCEPTED" | "PENDING" = "ACCEPTED",
    createdAt: Date = NOW,
  ) {
    const orderType = overrides.orderType ?? "MARKET";
    return {
      id: randomUUID(),
      command: {
        accountId,
        clientCommandId: randomUUID(),
        orderType,
        side: "BUY" as const,
        symbol: "NAS100",
        requestedVolume: "1",
        requestedPrice: orderType === "MARKET" ? null : "20500",
        stopLoss: null,
        takeProfit: null,
        ...overrides,
      },
      expectedAccountVersion: 0n,
      status,
      createdAt,
    };
  }

  it("ENG-INERT-order leaves every lifecycle table empty and keeps placement and replay unchanged", async () => {
    const persistence = new PostgresOrderPersistence(testDatabase.client);
    const input = placement({ clientCommandId: "inert-order" });
    const created = await persistence.createOrReplay(input);
    expect(created).toMatchObject({
      outcome: "CREATED",
      order: { id: input.id, status: "ACCEPTED", version: 0n, orderType: "MARKET" },
    });
    await expect(persistence.createOrReplay({ ...input, id: randomUUID() })).resolves.toMatchObject(
      { outcome: "REPLAY", order: { id: input.id } },
    );
    const limit = await persistence.createOrReplay(
      placement({ clientCommandId: "inert-limit", orderType: "LIMIT" }, "PENDING"),
    );
    await expect(
      persistence.triggerPending({
        accountId,
        orderId: limit.order.id,
        expectedVersion: 0n,
        expectedAccountVersion: 0n,
        triggeredAt: NOW,
      }),
    ).resolves.toMatchObject({ outcome: "TRIGGERED", order: { version: 1n } });
    expect(await orderCount()).toBe("2");
    expect(await lifecycleTableCounts()).toEqual({
      account_lifecycles: "0",
      account_lifecycle_accounts: "0",
      account_lifecycle_holds: "0",
      account_activity_events: "0",
      account_liquidation_intents: "0",
    });
    const outbox = await testDatabase.client.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM outbox_messages WHERE event_type = 'AccountQualifyingActivityRecorded'",
      [],
    );
    expect(outbox.rows[0]?.count).toBe("0");
  });

  it("ENG-ORDER-activity records accepted market and LIMIT placement in the order transaction", async () => {
    const lifecycleId = await openLifecycle(accountId, 48);
    const persistence = new PostgresOrderPersistence(testDatabase.client);
    const first = await persistence.createOrReplay(placement({ clientCommandId: "act-market" }));
    expect(first.outcome).toBe("CREATED");
    expect(await activityEvents()).toEqual([
      {
        event_kind: "ORDER_ACCEPTED",
        actor_class: "TRADER",
        reason_code: "MARKET",
        effective_at: NOW,
      },
    ]);
    let row = await lifecycleRow(lifecycleId);
    expect(row).toMatchObject({
      state: "OPEN",
      version: "2",
      last_qualifying_activity_at: NOW,
      inactivity_deadline_at: new Date(NOW.getTime() + 240 * HOUR),
    });

    const later = new Date(NOW.getTime() + HOUR);
    await setDatabaseRiskClock(testDatabase, later);
    const second = await persistence.createOrReplay(
      placement({ clientCommandId: "act-limit", orderType: "LIMIT" }, "PENDING", later),
    );
    expect(second.outcome).toBe("CREATED");
    expect(
      (await activityEvents()).map((event) => [event.reason_code, event.effective_at]),
    ).toEqual([
      ["MARKET", NOW],
      ["LIMIT", later],
    ]);
    row = await lifecycleRow(lifecycleId);
    expect(row).toMatchObject({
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

  it("ENG-ORDER-replay adds no activity and a trigger is not activity", async () => {
    const lifecycleId = await openLifecycle(accountId, 48);
    const persistence = new PostgresOrderPersistence(testDatabase.client);
    const input = placement({ clientCommandId: "act-replay", orderType: "STOP" }, "PENDING");
    const created = await persistence.createOrReplay(input);
    expect(created.outcome).toBe("CREATED");
    const before = await lifecycleRow(lifecycleId);
    await expect(persistence.createOrReplay({ ...input, id: randomUUID() })).resolves.toMatchObject(
      { outcome: "REPLAY" },
    );
    await setDatabaseRiskClock(testDatabase, new Date(NOW.getTime() + HOUR));
    await expect(
      persistence.triggerPending({
        accountId,
        orderId: created.order.id,
        expectedVersion: 0n,
        expectedAccountVersion: 0n,
        triggeredAt: new Date(NOW.getTime() + HOUR),
      }),
    ).resolves.toMatchObject({ outcome: "TRIGGERED" });
    expect(await activityEvents()).toHaveLength(1);
    expect(await lifecycleRow(lifecycleId)).toEqual(before);
  });

  it("ENG-ORDER-rollback removes the order, event and deadline move together", async () => {
    const lifecycleId = await openLifecycle(accountId, 48);
    const before = await lifecycleRow(lifecycleId);
    await testDatabase.client.query(
      `CREATE FUNCTION public.eng_order_forced_failure() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN RAISE EXCEPTION 'ENG_ORDER_FORCED_FAILURE'; END $$`,
      [],
    );
    await testDatabase.client.query(
      `CREATE TRIGGER eng_order_forced_failure AFTER UPDATE ON account_lifecycles
         FOR EACH ROW WHEN (NEW.last_qualifying_activity_at IS DISTINCT FROM OLD.last_qualifying_activity_at)
         EXECUTE FUNCTION public.eng_order_forced_failure()`,
      [],
    );
    try {
      await expect(
        new PostgresOrderPersistence(testDatabase.client).createOrReplay(
          placement({ clientCommandId: "act-rollback" }),
        ),
      ).rejects.toMatchObject({ name: "OrderPersistenceFailure" });
    } finally {
      await testDatabase.client.query(
        "DROP TRIGGER eng_order_forced_failure ON account_lifecycles",
        [],
      );
      await testDatabase.client.query("DROP FUNCTION public.eng_order_forced_failure()", []);
    }
    expect(await orderCount()).toBe("0");
    expect(await activityEvents()).toEqual([]);
    expect(await lifecycleRow(lifecycleId)).toEqual(before);
  });

  it("ENG-ORDER-deadline refuses placement at the inactivity deadline and commits the terminalization", async () => {
    const lifecycleId = await openLifecycle(accountId, 240);
    const persistence = new PostgresOrderPersistence(testDatabase.client);
    await expect(
      persistence.createOrReplay(placement({ clientCommandId: "deadline-order" })),
    ).rejects.toMatchObject({ name: "TradingEntitlementError", code: "ACCOUNT_NOT_ACTIVE" });
    expect(await orderCount()).toBe("0");
    expect(await activityEvents()).toEqual([]);
    const fresh = await lifecycleRow(lifecycleId);
    expect(fresh).toMatchObject({
      state: "PERMANENTLY_CLOSED",
      terminal_reasons: ["INACTIVITY"],
      terminal_effective_at: NOW,
    });
    // The account status is not projected (OI-1) and a later command is refused the same way.
    const status = await testDatabase.client.query<{ status: string }>(
      "SELECT status FROM trading_accounts WHERE id = $1",
      [accountId],
    );
    expect(status.rows[0]?.status).toBe("ACTIVE");
    await expect(
      persistence.createOrReplay(placement({ clientCommandId: "deadline-order-2" })),
    ).rejects.toMatchObject({ code: "ACCOUNT_NOT_ACTIVE" });
    expect(await orderCount()).toBe("0");
  });

  it("ENG-ORDER-expired refuses placement after committing one expiry hold and intent", async () => {
    const lifecycleId = await openLifecycle(accountId, 24);
    // The fixture is paid through Monday 2026-09-14T00:00Z. At 2026-09-15T12:00Z coverage expired
    // 36 hours ago, inactivity is due on 2026-09-16 and unpaid termination on 2026-09-24.
    await setDatabaseRiskClock(testDatabase, new Date("2026-09-15T12:00:00.000Z"));
    const persistence = new PostgresOrderPersistence(testDatabase.client);
    await expect(
      persistence.createOrReplay(placement({ clientCommandId: "expired-order" })),
    ).rejects.toMatchObject({ name: "TradingEntitlementError", code: "BILLING_NOT_ENTITLED" });
    expect(await orderCount()).toBe("0");
    expect(await lifecycleRow(lifecycleId)).toMatchObject({ state: "OPEN" });
    const counts = await lifecycleTableCounts();
    expect(counts["account_lifecycle_holds"]).toBe("1");
    expect(counts["account_liquidation_intents"]).toBe("1");
    expect(counts["account_activity_events"]).toBe("0");
    const hold = await testDatabase.client.query<{ reason: string; status: string }>(
      "SELECT reason, status FROM account_lifecycle_holds",
      [],
    );
    expect(hold.rows).toEqual([{ reason: "SUBSCRIPTION_EXPIRY", status: "ACTIVE" }]);
    // Refusal is repeatable and materializes nothing twice.
    await expect(
      persistence.createOrReplay(placement({ clientCommandId: "expired-order-2" })),
    ).rejects.toMatchObject({ code: "BILLING_NOT_ENTITLED" });
    expect(await lifecycleTableCounts()).toEqual(counts);
  });

  it("ENG-ORDER-trigger-deadline refuses a trigger at the deadline and leaves the order pending", async () => {
    // Activated exactly 240 hours ago: the deadline is now. The pending order pre-dates the gate.
    const lifecycleId = await openLifecycle(accountId, 240);
    const orderId = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO orders
         (id, trading_account_id, client_command_id, order_type, side, symbol, requested_volume,
          requested_price, status, created_at, version)
       VALUES ($1, $2, 'trigger-deadline', 'LIMIT', 'BUY', 'NAS100', '1', '20500', 'PENDING', $3, 0)`,
      [orderId, accountId, new Date(NOW.getTime() - 100 * HOUR)],
    );
    const deadline = NOW;
    await expect(
      new PostgresOrderPersistence(testDatabase.client).triggerPending({
        accountId,
        orderId,
        expectedVersion: 0n,
        expectedAccountVersion: 0n,
        triggeredAt: deadline,
      }),
    ).rejects.toMatchObject({ name: "TradingEntitlementError", code: "ACCOUNT_NOT_ACTIVE" });
    const stored = await testDatabase.client.query<{ status: string; version: string }>(
      "SELECT status, version FROM orders WHERE id = $1",
      [orderId],
    );
    expect(stored.rows[0]).toEqual({ status: "PENDING", version: "0" });
    expect(await lifecycleRow(lifecycleId)).toMatchObject({
      state: "PERMANENTLY_CLOSED",
      terminal_reasons: ["INACTIVITY"],
      terminal_effective_at: deadline,
    });
  });

  // PV-ROLLING-MODEL-002 Phase 4 (U3): an unreconciled liquidation duty blocks new exposure.
  async function insertDutyIntent(lifecycleId: string, forAccount: string): Promise<string> {
    const id = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO account_liquidation_intents
         (id, lifecycle_id, trading_account_id, cause, source_generation_key, required_at, available_at)
       VALUES ($1, $2, $3, 'SUBSCRIPTION_EXPIRY', $4, $5, $5)`,
      [id, lifecycleId, forAccount, `gen-${randomUUID()}`, new Date(NOW.getTime() - 60_000)],
    );
    return id;
  }

  it("ENG-GATE-order refuses placement with active coverage while a duty is unreconciled", async () => {
    const lifecycleId = await openLifecycle(accountId, 48);
    await insertDutyIntent(lifecycleId, accountId);
    await expect(
      new PostgresOrderPersistence(testDatabase.client).createOrReplay(
        placement({ clientCommandId: "gate-order" }),
      ),
    ).rejects.toMatchObject({ name: "TradingEntitlementError", code: "ACCOUNT_NOT_ACTIVE" });
    expect(await orderCount()).toBe("0");
    expect(await lifecycleRow(lifecycleId)).toMatchObject({ state: "OPEN" });
  });

  it("ENG-GATE-trigger refuses a trigger while a duty is unreconciled and leaves the order pending", async () => {
    const lifecycleId = await openLifecycle(accountId, 48);
    const persistence = new PostgresOrderPersistence(testDatabase.client);
    const created = await persistence.createOrReplay(
      placement({ clientCommandId: "gate-trigger", orderType: "LIMIT" }, "PENDING"),
    );
    await insertDutyIntent(lifecycleId, accountId);
    await expect(
      persistence.triggerPending({
        accountId,
        orderId: created.order.id,
        expectedVersion: 0n,
        expectedAccountVersion: 0n,
        triggeredAt: NOW,
      }),
    ).rejects.toMatchObject({ name: "TradingEntitlementError", code: "ACCOUNT_NOT_ACTIVE" });
    const stored = await testDatabase.client.query<{ status: string; version: string }>(
      "SELECT status, version::text AS version FROM orders WHERE id = $1",
      [created.order.id],
    );
    expect(stored.rows[0]).toEqual({ status: "PENDING", version: "0" });
  });
});
