import { describe, expect, it } from "vitest";
import { TradableQuoteUnavailableError } from "../../market-data/index.js";
import { EngineRuntime } from "../../runtime/application/index.js";
import { createHydratedAccountFixture } from "../../runtime/domain/engine-hot-state.fixture.js";
import type { HydratedAcceptedOrder, HydratedTradingAccount } from "../../runtime/domain/index.js";
import { ExecutionRecoveryService } from "./execution-recovery-service.js";
import { MarketExecutionService } from "./execution-service.js";
import {
  OrderPersistenceFailure,
  type OpeningExecutionPersistencePort,
  type OpeningPositionRecord,
  type PersistOpeningExecutionInput,
  type PersistOpeningExecutionResult,
} from "./ports.js";

const NOW = new Date("2026-09-06T12:00:00.000Z");

function accepted(id: string, accountId = "account-1", symbol = "NAS100"): HydratedAcceptedOrder {
  return Object.freeze({
    id,
    tradingAccountId: accountId,
    orderType: "MARKET",
    side: "BUY",
    symbol,
    requestedVolume: "1",
    requestedPrice: null,
    stopLoss: null,
    takeProfit: null,
    version: 0n,
  });
}

function account(id: string, acceptedOrders: readonly HydratedAcceptedOrder[]) {
  return {
    ...createHydratedAccountFixture(id, NOW.toISOString().slice(0, 10)),
    positions: [],
    pendingOrders: [],
    acceptedOrders,
  } satisfies HydratedTradingAccount;
}

class RecoveryPersistence implements OpeningExecutionPersistencePort {
  readonly durableOrders = new Set<string>();
  readonly durablePositions = new Map<string, OpeningPositionRecord>();
  readonly failedOrders = new Set<string>();
  readonly lostCommitResponses = new Set<string>();
  readonly attempts: string[] = [];
  readonly activeByAccount = new Map<string, number>();
  maxSameAccountConcurrency = 0;
  activeGlobal = 0;
  maxGlobalConcurrency = 0;

  async persistOpeningExecution(
    input: PersistOpeningExecutionInput,
  ): Promise<PersistOpeningExecutionResult> {
    this.attempts.push(input.orderId);
    const activeForAccount = (this.activeByAccount.get(input.accountId) ?? 0) + 1;
    this.activeByAccount.set(input.accountId, activeForAccount);
    this.maxSameAccountConcurrency = Math.max(this.maxSameAccountConcurrency, activeForAccount);
    this.activeGlobal += 1;
    this.maxGlobalConcurrency = Math.max(this.maxGlobalConcurrency, this.activeGlobal);
    try {
      await new Promise<void>((resolve) => setTimeout(resolve, 2));
      if (this.failedOrders.has(input.orderId)) throw new OrderPersistenceFailure("failed");
      if (this.durableOrders.has(input.orderId)) {
        return {
          outcome: "ALREADY_FILLED",
          order: this.#filledOrder(input),
          position: this.durablePositions.get(input.orderId)!,
        };
      }
      this.durableOrders.add(input.orderId);
      this.durablePositions.set(input.orderId, {
        id: input.positionId,
        tradingAccountId: input.accountId,
        symbol: "NAS100",
        side: "BUY",
        initialVolume: "1",
        openVolume: "1",
        entryPrice: input.executionPrice,
        requiredMargin: input.requiredMargin,
        stopLoss: null,
        takeProfit: null,
        openedAt: input.executedAt,
        status: "OPEN",
        version: 0n,
      });
      if (this.lostCommitResponses.delete(input.orderId)) {
        throw new OrderPersistenceFailure("Injected lost commit response");
      }
      return {
        outcome: "FILLED",
        order: this.#filledOrder(input),
        position: {
          id: input.positionId,
          tradingAccountId: input.accountId,
          symbol: "NAS100",
          side: "BUY",
          initialVolume: "1",
          openVolume: "1",
          entryPrice: input.executionPrice,
          requiredMargin: input.requiredMargin,
          stopLoss: null,
          takeProfit: null,
          openedAt: input.executedAt,
          status: "OPEN",
          version: 0n,
        },
      };
    } finally {
      this.activeGlobal -= 1;
      this.activeByAccount.set(input.accountId, activeForAccount - 1);
    }
  }

  #filledOrder(input: PersistOpeningExecutionInput) {
    return {
      id: input.orderId,
      accountId: input.accountId,
      clientCommandId: `command-${input.orderId}`,
      orderType: "MARKET" as const,
      side: "BUY" as const,
      symbol: "NAS100",
      requestedVolume: "1",
      requestedPrice: null,
      stopLoss: null,
      takeProfit: null,
      status: "FILLED" as const,
      createdAt: NOW,
      activatedAt: null,
      triggeredAt: null,
      filledAt: NOW,
      cancelledAt: null,
      rejectedAt: null,
      rejectionCode: null,
      version: 1n,
    };
  }
}

function harness(
  orders: readonly HydratedAcceptedOrder[],
  initialMarketReady = true,
  persistence = new RecoveryPersistence(),
) {
  const accounts = [...new Set(orders.map((order) => order.tradingAccountId))].map((accountId) =>
    account(
      accountId,
      orders.filter((order) => order.tradingAccountId === accountId),
    ),
  );
  let marketReady = initialMarketReady;
  const runtime = new EngineRuntime(
    "recovery-test",
    {
      load: () => Promise.resolve({ accounts, hydratedAt: NOW }),
      ping: () => Promise.resolve(true),
    },
    { acquire: () => Promise.resolve(true), release: () => Promise.resolve() },
    {
      start: () => Promise.resolve(),
      updateRequiredSymbols: () => undefined,
      isReady: () => marketReady,
      reconcile: () => marketReady,
      onStateChange: () => () => undefined,
      stopAccepting: () => {
        marketReady = false;
      },
      stop: () => Promise.resolve(),
    },

    { now: () => new Date(NOW) },
  );
  const unavailableQuotes = new Set<string>();
  const unavailableMargins = new Set<string>();
  let nextId = 0;
  const executionService = new MarketExecutionService({
    runtime,
    persistence,
    marketData: {
      requireTradableQuote(symbol) {
        if (unavailableQuotes.has(symbol)) {
          throw new TradableQuoteUnavailableError(symbol, "QUOTE_STALE");
        }
        return {
          symbol,
          bid: "100",
          ask: "101",
          providerId: "provider-1",
          providerTimestamp: NOW.toISOString(),
        };
      },
    },
    policy: {
      resolveMarketExecutionPolicy: (_account, order) =>
        unavailableMargins.has(order.id)
          ? { available: false, reason: "REQUIRED_MARGIN_UNAVAILABLE" }
          : {
              available: true,
              policy: {
                maxOpenPositions: 10,
                hedgingRestricted: true,
                spreadMarkupPoints: "0",
                adverseSlippagePoints: "0",
                commission: "0",
                requiredMargin: "100",
              },
            },
    },
    clock: { now: () => new Date(NOW) },
    createId: () => `generated-${++nextId}`,
  });
  const recovery = new ExecutionRecoveryService({ runtime, executionService });
  recovery.start();
  return {
    runtime,
    persistence,
    recovery,
    unavailableQuotes,
    unavailableMargins,
    setMarketReady: (ready: boolean) => {
      marketReady = ready;
    },
  };
}

describe("ACCEPTED MARKET execution recovery", () => {
  it("bounds a large multi-account backlog to the available production pool capacity", async () => {
    const test = harness(
      Array.from({ length: 100 }, (_, index) => accepted(`order-${index}`, `account-${index}`)),
    );
    try {
      await test.runtime.start();
      expect(test.persistence.maxGlobalConcurrency).toBe(7);
      expect(test.persistence.durableOrders.size).toBe(100);
      expect(test.runtime.hotState?.outstandingAcceptedOrders()).toEqual([]);
    } finally {
      await test.runtime.stop();
    }
  });

  it("honors a lower worker limit and rejects invalid limits", async () => {
    const test = harness(
      Array.from({ length: 20 }, (_, index) => accepted(`order-${index}`, `account-${index}`)),
      false,
    );
    await test.runtime.start();
    test.recovery.stop();
    let active = 0;
    let maximum = 0;
    const executionService = {
      execute: async () => {
        active += 1;
        maximum = Math.max(maximum, active);
        await new Promise<void>((resolve) => setImmediate(resolve));
        active -= 1;
      },
    };
    try {
      for (const concurrency of [0, -1, 9, 1.5, NaN]) {
        expect(
          () =>
            new ExecutionRecoveryService({ runtime: test.runtime, executionService, concurrency }),
        ).toThrow();
      }
      test.setMarketReady(true);
      await test.runtime.refreshReadiness();
      const recovery = new ExecutionRecoveryService({
        runtime: test.runtime,
        executionService,
        concurrency: 2,
      });
      await expect(recovery.recover()).resolves.toEqual({
        attempted: 20,
        completed: 20,
        retryable: 0,
      });
      expect(maximum).toBe(2);
    } finally {
      await test.runtime.stop();
    }
  });

  it("is a no-op when no ACCEPTED orders are outstanding", async () => {
    const test = harness([]);
    await test.runtime.start();
    await expect(test.recovery.recover()).resolves.toEqual({
      attempted: 0,
      completed: 0,
      retryable: 0,
    });
    expect(test.persistence.attempts).toEqual([]);
    await test.runtime.stop();
  });

  it("drains an eligible ACCEPTED order once when startup reaches READY", async () => {
    const test = harness([accepted("order-1")]);
    await test.runtime.start();
    expect(test.persistence.attempts).toEqual(["order-1"]);
    expect(test.persistence.durableOrders).toEqual(new Set(["order-1"]));
    expect(test.runtime.hotState?.outstandingAcceptedOrders()).toEqual([]);
    await test.runtime.stop();
  });

  it("waits for runtime reconciliation and drains when the lifecycle becomes READY", async () => {
    const test = harness([accepted("order-1")], false);
    await expect(test.runtime.start()).resolves.toMatchObject({
      phase: "WAITING_FOR_MARKET_DATA",
      ready: false,
    });
    expect(test.persistence.attempts).toEqual([]);
    test.setMarketReady(true);
    await expect(test.runtime.refreshReadiness()).resolves.toMatchObject({
      phase: "READY",
      ready: true,
    });
    expect(test.persistence.durableOrders).toEqual(new Set(["order-1"]));
    await test.runtime.stop();
  });

  it("processes every eligible order in a multi-order backlog", async () => {
    const test = harness([accepted("order-1"), accepted("order-2", "account-2", "EURUSD")]);
    await test.runtime.start();
    expect(test.persistence.durableOrders).toEqual(new Set(["order-1", "order-2"]));
    expect(test.runtime.hotState?.outstandingAcceptedOrders()).toEqual([]);
    await test.runtime.stop();
  });

  it("serializes same-account orders through Task 4", async () => {
    const test = harness([accepted("order-1"), accepted("order-2")]);
    await test.runtime.start();
    expect(test.persistence.maxSameAccountConcurrency).toBe(1);
    expect(test.persistence.durableOrders.size).toBe(2);
    await test.runtime.stop();
  });

  it("allows different accounts to execute independently", async () => {
    const test = harness([accepted("order-1"), accepted("order-2", "account-2")]);
    await test.runtime.start();
    expect(test.persistence.maxGlobalConcurrency).toBe(2);
    expect(test.persistence.durableOrders.size).toBe(2);
    await test.runtime.stop();
  });

  it("leaves a stale-quote order ACCEPTED and retries on a later lifecycle attempt", async () => {
    const test = harness([accepted("order-1")]);
    test.unavailableQuotes.add("NAS100");
    await test.runtime.start();
    expect(test.persistence.attempts).toEqual([]);
    expect(test.runtime.hotState?.outstandingAcceptedOrders()).toHaveLength(1);
    test.unavailableQuotes.clear();
    await expect(test.recovery.recover()).resolves.toMatchObject({ completed: 1 });
    expect(test.persistence.durableOrders.size).toBe(1);
    await test.runtime.stop();
  });

  it("leaves unavailable-margin work ACCEPTED and retryable", async () => {
    const test = harness([accepted("order-1")]);
    test.unavailableMargins.add("order-1");
    await test.runtime.start();
    expect(test.persistence.attempts).toEqual([]);
    expect(test.runtime.hotState?.outstandingAcceptedOrders()).toHaveLength(1);
    test.unavailableMargins.clear();
    await expect(test.recovery.recover()).resolves.toMatchObject({ completed: 1 });
    await test.runtime.stop();
  });

  it("leaves persistence failures in the backlog for a later retry", async () => {
    const test = harness([accepted("order-1")]);
    test.persistence.failedOrders.add("order-1");
    await test.runtime.start();
    expect(test.runtime.hotState?.outstandingAcceptedOrders()).toHaveLength(1);
    test.persistence.failedOrders.clear();
    await expect(test.recovery.recover()).resolves.toMatchObject({ completed: 1 });
    expect(test.persistence.durableOrders.size).toBe(1);
    await test.runtime.stop();
  });

  it("continues same-account recovery after one order fails", async () => {
    const test = harness([accepted("order-1"), accepted("order-2")]);
    test.persistence.failedOrders.add("order-1");
    await test.runtime.start();
    expect(test.persistence.attempts).toEqual(["order-1", "order-2"]);
    expect(test.persistence.durableOrders).toEqual(new Set(["order-2"]));
    expect(test.runtime.hotState?.outstandingAcceptedOrders()).toEqual([accepted("order-1")]);
    await test.runtime.stop();
  });

  it("treats an already-filled persistence replay as a no-op without duplicate durability", async () => {
    const test = harness([accepted("order-1")]);
    test.persistence.lostCommitResponses.add("order-1");
    await test.runtime.start();
    await test.recovery.recover();
    expect(test.persistence.durableOrders.size).toBe(1);
    expect(test.runtime.hotState?.outstandingAcceptedOrders()).toHaveLength(0);
    expect(test.runtime.hotState?.positionCount).toBe(1);
    await test.runtime.stop();
  });

  it("draining twice still creates exactly one durable result", async () => {
    const test = harness([accepted("order-1")]);
    await test.runtime.start();
    await test.recovery.recover();
    expect(test.persistence.attempts).toEqual(["order-1"]);
    expect(test.persistence.durableOrders.size).toBe(1);
    await test.runtime.stop();
  });

  it("reconstructs safely after a committed fill response is lost", async () => {
    const persistence = new RecoveryPersistence();
    persistence.lostCommitResponses.add("order-1");
    const beforeRestart = harness([accepted("order-1")], true, persistence);
    await beforeRestart.runtime.start();
    expect(persistence.durableOrders).toEqual(new Set(["order-1"]));
    expect(beforeRestart.runtime.hotState?.outstandingAcceptedOrders()).toEqual([
      accepted("order-1"),
    ]);
    await beforeRestart.runtime.stop();

    const afterRestart = harness([], true, persistence);
    await afterRestart.runtime.start();
    expect(persistence.attempts).toEqual(["order-1"]);
    expect(persistence.durableOrders).toEqual(new Set(["order-1"]));
    expect(afterRestart.runtime.hotState?.outstandingAcceptedOrders()).toEqual([]);
    await afterRestart.runtime.stop();
  });

  it("does not start recovery work after shutdown", async () => {
    const test = harness([accepted("order-1")], false);
    await test.runtime.start();
    await test.runtime.stop();
    test.setMarketReady(true);
    await expect(test.recovery.recover()).resolves.toEqual({
      attempted: 0,
      completed: 0,
      retryable: 0,
    });
    expect(test.persistence.attempts).toEqual([]);
  });
});
