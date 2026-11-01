import { describe, expect, it, vi } from "vitest";
import { TradableQuoteUnavailableError } from "../../market-data/index.js";
import { EngineRuntime } from "../../runtime/application/index.js";
import { createHydratedAccountFixture } from "../../runtime/domain/engine-hot-state.fixture.js";
import type { HydratedAcceptedOrder, HydratedTradingAccount } from "../../runtime/domain/index.js";
import { ExecutionRecoveryService } from "./execution-recovery-service.js";
import { MarketExecutionService } from "./execution-service.js";
import {
  type OpeningExecutionPersistencePort,
  type PersistOpeningExecutionInput,
  type PersistOpeningExecutionResult,
} from "./ports.js";
import {
  StaleAcceptedOrderRejectionService,
  type RejectStaleAcceptedOrderInput,
  type RejectStaleAcceptedOrderResult,
  type StaleAcceptedOrderPersistencePort,
} from "./stale-accepted-order-rejection-service.js";
import { STALE_ACCEPTED_ORDER_REJECTION_CODE } from "./stale-accepted-order-policy.js";

// D-69 through the real EngineRuntime + ExecutionRecoveryService + MarketExecutionService:
// at recovery an ACCEPTED market order older than 30 s is rejected (never executed), a newer
// one fills, and the rejection is idempotent and durable-first.

const NOW = new Date("2026-09-06T12:00:30.000Z");

function acceptedAgo(id: string, ageMilliseconds: number | null, accountId = "account-1") {
  return Object.freeze({
    id,
    tradingAccountId: accountId,
    orderType: "MARKET" as const,
    side: "BUY" as const,
    symbol: "NAS100",
    requestedVolume: "1",
    requestedPrice: null,
    stopLoss: null,
    takeProfit: null,
    version: 0n,
    ...(ageMilliseconds === null ? {} : { acceptedAt: new Date(NOW.getTime() - ageMilliseconds) }),
  }) satisfies HydratedAcceptedOrder;
}

class FillPersistence implements OpeningExecutionPersistencePort {
  readonly filled: string[] = [];
  persistOpeningExecution(
    input: PersistOpeningExecutionInput,
  ): Promise<PersistOpeningExecutionResult> {
    this.filled.push(input.orderId);
    return Promise.resolve({
      outcome: "FILLED",
      order: {
        id: input.orderId,
        accountId: input.accountId,
        clientCommandId: `command-${input.orderId}`,
        orderType: "MARKET",
        side: "BUY",
        symbol: "NAS100",
        requestedVolume: "1",
        requestedPrice: null,
        stopLoss: null,
        takeProfit: null,
        status: "FILLED",
        createdAt: NOW,
        activatedAt: null,
        triggeredAt: null,
        filledAt: NOW,
        cancelledAt: null,
        rejectedAt: null,
        rejectionCode: null,
        version: 1n,
      },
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
    });
  }
}

/** Durable orders table for the rejection write; mirrors the SQL guard `status='ACCEPTED' AND
 * created_at < staleBefore`. */
class RejectionPersistence implements StaleAcceptedOrderPersistencePort {
  readonly status = new Map<string, string>();
  readonly createdAt = new Map<string, Date>();
  readonly calls: RejectStaleAcceptedOrderInput[] = [];
  readonly rejectionCodes = new Map<string, string>();
  failWith: Error | undefined;
  accountActive = true;

  seed(order: HydratedAcceptedOrder) {
    this.status.set(order.id, "ACCEPTED");
    if (order.acceptedAt) this.createdAt.set(order.id, order.acceptedAt);
  }

  rejectStaleAcceptedMarketOrder(
    input: RejectStaleAcceptedOrderInput,
  ): Promise<RejectStaleAcceptedOrderResult> {
    this.calls.push(input);
    if (this.failWith) return Promise.reject(this.failWith);
    if (!this.accountActive) return Promise.resolve({ outcome: "ACCOUNT_NOT_ACTIVE" });
    const status = this.status.get(input.orderId) ?? null;
    if (status !== "ACCEPTED") return Promise.resolve({ outcome: "NOT_ACCEPTED", status });
    const created = this.createdAt.get(input.orderId);
    if (created === undefined || !(created < input.staleBefore))
      return Promise.resolve({ outcome: "NOT_STALE" });
    this.status.set(input.orderId, "REJECTED");
    this.rejectionCodes.set(input.orderId, input.rejectionCode);
    return Promise.resolve({ outcome: "REJECTED" });
  }
}

function harness(orders: readonly HydratedAcceptedOrder[], options: { now?: () => Date } = {}) {
  const now = options.now ?? (() => new Date(NOW));
  const byAccount = new Map<string, HydratedAcceptedOrder[]>();
  for (const order of orders)
    byAccount.set(order.tradingAccountId, [
      ...(byAccount.get(order.tradingAccountId) ?? []),
      order,
    ]);
  const accounts: HydratedTradingAccount[] = [...byAccount.entries()].map(([id, accepted]) => ({
    ...createHydratedAccountFixture(id, NOW.toISOString().slice(0, 10)),
    positions: [],
    pendingOrders: [],
    acceptedOrders: accepted,
  }));
  const runtime = new EngineRuntime(
    "stale-order-test",
    {
      load: () => Promise.resolve({ accounts, hydratedAt: NOW }),
      ping: () => Promise.resolve(true),
    },
    { acquire: () => Promise.resolve(true), release: () => Promise.resolve() },
    {
      start: () => Promise.resolve(),
      updateRequiredSymbols: () => undefined,
      isReady: () => true,
      reconcile: () => true,
      onStateChange: () => () => undefined,
      stopAccepting: () => undefined,
      stop: () => Promise.resolve(),
    },
    { now },
  );
  const fills = new FillPersistence();
  const rejections = new RejectionPersistence();
  for (const order of orders) rejections.seed(order);
  const onRejected = vi.fn();
  let nextId = 0;
  const executionService = new MarketExecutionService({
    runtime,
    persistence: fills,
    marketData: {
      requireTradableQuote(symbol) {
        if (symbol === "BROKEN") throw new TradableQuoteUnavailableError(symbol, "QUOTE_STALE");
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
      resolveMarketExecutionPolicy: () => ({
        available: true,
        policy: {
          maxOpenPositions: 10,
          hedgingRestricted: true,
          spreadMarkupPoints: "0",
          adverseSlippagePoints: "0",
          commission: "0",
          requiredMargin: "100",
        },
      }),
    },
    clock: { now },
    createId: () => `generated-${++nextId}`,
  });
  const staleOrders = new StaleAcceptedOrderRejectionService({
    runtime,
    persistence: rejections,
    clock: { now },
    onRejected,
  });
  const recovery = new ExecutionRecoveryService({ runtime, executionService, staleOrders });
  recovery.start();
  return { runtime, fills, rejections, staleOrders, recovery, onRejected };
}

describe("D-69 stale ACCEPTED market orders at Engine recovery", () => {
  it.each([
    ["29.999 s old fills", 29_999, "fills"],
    ["30.000 s old fills (not older than 30 s)", 30_000, "fills"],
    ["30.001 s old is rejected", 30_001, "rejects"],
  ])("%s", async (_name, age, expected) => {
    const order = acceptedAgo("order-1", age);
    const test = harness([order]);
    try {
      await test.runtime.start();
      if (expected === "fills") {
        expect(test.fills.filled).toEqual(["order-1"]);
        expect(test.rejections.calls).toEqual([]);
        expect(test.rejections.status.get("order-1")).toBe("ACCEPTED");
      } else {
        expect(test.fills.filled).toEqual([]);
        expect(test.rejections.status.get("order-1")).toBe("REJECTED");
        expect(test.rejections.rejectionCodes.get("order-1")).toBe(
          STALE_ACCEPTED_ORDER_REJECTION_CODE,
        );
        expect(test.runtime.hotState?.outstandingAcceptedOrders()).toEqual([]);
      }
    } finally {
      await test.runtime.stop();
    }
  });

  it("rejects only the stale orders of a mixed backlog and fills the rest", async () => {
    const test = harness([
      acceptedAgo("stale", 45_000, "account-1"),
      acceptedAgo("fresh", 5_000, "account-2"),
      acceptedAgo("placed-this-tenure", null, "account-3"),
    ]);
    try {
      await test.runtime.start();
      expect(test.fills.filled.sort()).toEqual(["fresh", "placed-this-tenure"]);
      expect(test.rejections.status.get("stale")).toBe("REJECTED");
      expect(test.onRejected).toHaveBeenCalledTimes(1);
      expect(test.onRejected).toHaveBeenCalledWith({
        orderId: "stale",
        accountId: "account-1",
        ageMilliseconds: 45_000,
      });
      expect(test.staleOrders.statistics()).toEqual({ rejected: 1, deferred: 0 });
    } finally {
      await test.runtime.stop();
    }
  });

  it("records the rejection durably with the database cutoff before dropping the order from memory", async () => {
    const test = harness([acceptedAgo("stale", 60_000)]);
    try {
      await test.runtime.start();
      expect(test.rejections.calls).toHaveLength(1);
      expect(test.rejections.calls[0]).toMatchObject({
        orderId: "stale",
        accountId: "account-1",
        rejectedAt: NOW,
        staleBefore: new Date(NOW.getTime() - 30_000),
        rejectionCode: "ORDER_STALE_AFTER_ENGINE_RESTART",
      });
    } finally {
      await test.runtime.stop();
    }
  });

  it("is idempotent: a second recovery pass neither rejects nor fills again", async () => {
    const test = harness([acceptedAgo("stale", 60_000)]);
    try {
      await test.runtime.start();
      await test.recovery.recover();
      await test.recovery.recover();
      expect(test.rejections.calls).toHaveLength(1);
      expect(test.fills.filled).toEqual([]);
    } finally {
      await test.runtime.stop();
    }
  });

  it("treats an order already rejected by an earlier pass as done (crash between write and memory drop)", async () => {
    const order = acceptedAgo("stale", 60_000);
    const test = harness([order]);
    test.rejections.status.set("stale", "REJECTED");
    try {
      await test.runtime.start();
      expect(test.fills.filled).toEqual([]);
      expect(test.runtime.hotState?.outstandingAcceptedOrders()).toEqual([]);
    } finally {
      await test.runtime.stop();
    }
  });

  it("reconciles instead of rejecting when the order was in fact already filled durably", async () => {
    const order = acceptedAgo("late-fill", 60_000);
    const test = harness([order]);
    test.rejections.status.set("late-fill", "FILLED");
    try {
      await test.runtime.start();
      // The idempotent execution path reconciles the hot state; no rejection is written.
      expect(test.fills.filled).toEqual(["late-fill"]);
      expect(test.rejections.status.get("late-fill")).toBe("FILLED");
    } finally {
      await test.runtime.stop();
    }
  });

  it("never fills a stale order when the rejection cannot be written; it stays retryable and later succeeds", async () => {
    const test = harness([acceptedAgo("stale", 60_000)]);
    test.rejections.failWith = new Error("database unavailable");
    try {
      await test.runtime.start();
      expect(test.fills.filled).toEqual([]);
      expect(test.runtime.hotState?.outstandingAcceptedOrders()).toHaveLength(1);
      expect(test.staleOrders.statistics().deferred).toBeGreaterThanOrEqual(1);

      test.rejections.failWith = undefined;
      await expect(test.recovery.recover()).resolves.toMatchObject({ retryable: 0 });
      expect(test.rejections.status.get("stale")).toBe("REJECTED");
      expect(test.fills.filled).toEqual([]);
    } finally {
      await test.runtime.stop();
    }
  });

  it("defers (does not fill) a stale order whose account is not active", async () => {
    const test = harness([acceptedAgo("stale", 60_000)]);
    test.rejections.accountActive = false;
    try {
      await test.runtime.start();
      expect(test.fills.filled).toEqual([]);
      expect(test.rejections.status.get("stale")).toBe("ACCEPTED");
      expect(test.runtime.hotState?.outstandingAcceptedOrders()).toHaveLength(1);
    } finally {
      await test.runtime.stop();
    }
  });

  it("lets the database cutoff overrule the in-memory age (belt and braces)", async () => {
    const order = acceptedAgo("skewed", 31_000);
    const test = harness([order]);
    // The durable row says it was accepted only 1 s ago.
    test.rejections.createdAt.set("skewed", new Date(NOW.getTime() - 1_000));
    try {
      await test.runtime.start();
      expect(test.rejections.status.get("skewed")).toBe("ACCEPTED");
      expect(test.fills.filled).toEqual(["skewed"]);
    } finally {
      await test.runtime.stop();
    }
  });

  it("does not run the policy at all without a stale-order dependency (existing behaviour)", async () => {
    const order = acceptedAgo("old", 3_600_000);
    const base = harness([order]);
    base.recovery.stop();
    const executionService = { execute: vi.fn(() => Promise.resolve()) };
    const recovery = new ExecutionRecoveryService({ runtime: base.runtime, executionService });
    try {
      await base.runtime.start();
      await recovery.recover();
      expect(executionService.execute).toHaveBeenCalledTimes(1);
    } finally {
      await base.runtime.stop();
    }
  });
});
