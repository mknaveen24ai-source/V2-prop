import type { NewsWindowGuardPort } from "./ports.js";
import { describe, expect, it } from "vitest";
import type { Clock } from "@propfirm/shared/time";
import { EngineRuntime } from "../../runtime/application/index.js";
import { createHydratedAccountFixture } from "../../runtime/domain/engine-hot-state.fixture.js";
import type { HydratedPendingOrder, HydratedTradingAccount } from "../../runtime/domain/index.js";
import { PendingTriggerService } from "./pending-trigger-service.js";
import {
  OrderPersistenceFailure,
  type PendingTriggerPersistencePort,
  type TriggerPendingOrderInput,
  type TriggerPendingOrderPersistenceResult,
} from "./ports.js";

const NOW = new Date("2026-09-09T12:00:00.000Z");

function pending(id: string, overrides: Partial<HydratedPendingOrder> = {}): HydratedPendingOrder {
  return Object.freeze({
    id,
    tradingAccountId: "account-1",
    orderType: "LIMIT",
    side: "BUY",
    symbol: "NAS100",
    requestedVolume: "1",
    requestedPrice: "101",
    stopLoss: null,
    takeProfit: null,
    version: 0n,
    ...overrides,
  });
}

function account(
  id: string,
  pendingOrders: readonly HydratedPendingOrder[],
): HydratedTradingAccount {
  return {
    ...createHydratedAccountFixture(id, NOW.toISOString().slice(0, 10)),
    positions: [],
    pendingOrders,
    acceptedOrders: [],
  };
}

class MemoryPendingTriggerPersistence implements PendingTriggerPersistencePort {
  readonly calls: TriggerPendingOrderInput[] = [];
  readonly states = new Map<string, "PENDING" | "TRIGGERED" | "CANCELLED">();
  readonly orders = new Map<string, HydratedPendingOrder>();
  readonly failures = new Set<string>();
  readonly activeByAccount = new Map<string, number>();
  maxSameAccountConcurrency = 0;
  activeGlobal = 0;
  maxGlobalConcurrency = 0;
  #gate: Promise<void> | undefined;
  #releaseGate: (() => void) | undefined;
  #entered: (() => void) | undefined;

  constructor(orders: readonly HydratedPendingOrder[]) {
    for (const order of orders) {
      this.orders.set(order.id, order);
      this.states.set(order.id, "PENDING");
    }
  }

  block(): Readonly<{ entered: Promise<void>; release: () => void }> {
    let enteredResolve: (() => void) | undefined;
    const entered = new Promise<void>((resolve) => (enteredResolve = resolve));
    this.#entered = enteredResolve;
    this.#gate = new Promise<void>((resolve) => (this.#releaseGate = resolve));
    return {
      entered,
      release: () => {
        this.#releaseGate?.();
        this.#gate = undefined;
        this.#releaseGate = undefined;
      },
    };
  }

  async triggerPending(
    input: TriggerPendingOrderInput,
  ): Promise<TriggerPendingOrderPersistenceResult> {
    this.calls.push(input);
    const activeForAccount = (this.activeByAccount.get(input.accountId) ?? 0) + 1;
    this.activeByAccount.set(input.accountId, activeForAccount);
    this.maxSameAccountConcurrency = Math.max(this.maxSameAccountConcurrency, activeForAccount);
    this.activeGlobal += 1;
    this.maxGlobalConcurrency = Math.max(this.maxGlobalConcurrency, this.activeGlobal);
    try {
      this.#entered?.();
      this.#entered = undefined;
      await this.#gate;
      if (this.failures.has(input.orderId)) {
        throw new OrderPersistenceFailure("Injected trigger persistence failure");
      }
      const order = this.orders.get(input.orderId);
      if (order === undefined) return { outcome: "NOT_FOUND" };
      if (order.tradingAccountId !== input.accountId) return { outcome: "ACCOUNT_MISMATCH" };
      const state = this.states.get(input.orderId);
      if (state === "TRIGGERED") {
        return { outcome: "ALREADY_TRIGGERED", order: this.#record(order, "TRIGGERED") };
      }
      if (state !== "PENDING") {
        return { outcome: "NOT_PENDING", order: this.#record(order, state ?? "CANCELLED") };
      }
      if (order.version !== input.expectedVersion) {
        return { outcome: "VERSION_MISMATCH", order: this.#record(order, "PENDING") };
      }
      this.states.set(input.orderId, "TRIGGERED");
      return { outcome: "TRIGGERED", order: this.#record(order, "TRIGGERED") };
    } finally {
      this.activeGlobal -= 1;
      this.activeByAccount.set(input.accountId, activeForAccount - 1);
    }
  }

  cancel(orderId: string): "CANCELLED" | "NOT_PENDING" {
    if (this.states.get(orderId) !== "PENDING") return "NOT_PENDING";
    this.states.set(orderId, "CANCELLED");
    return "CANCELLED";
  }

  #record(order: HydratedPendingOrder, status: "PENDING" | "TRIGGERED" | "CANCELLED") {
    return {
      id: order.id,
      accountId: order.tradingAccountId,
      clientCommandId: `command-${order.id}`,
      orderType: order.orderType,
      side: order.side,
      symbol: order.symbol,
      requestedVolume: order.requestedVolume,
      requestedPrice: order.requestedPrice,
      stopLoss: order.stopLoss,
      takeProfit: order.takeProfit,
      status,
      createdAt: NOW,
      activatedAt: null,
      triggeredAt: status === "TRIGGERED" ? NOW : null,
      filledAt: null,
      cancelledAt: status === "CANCELLED" ? NOW : null,
      rejectedAt: null,
      rejectionCode: null,
      version: status === "PENDING" ? order.version : order.version + 1n,
    };
  }
}

function harness(orders: readonly HydratedPendingOrder[], newsWindow?: NewsWindowGuardPort) {
  // Unit authority double; real capability issuance/lifetime is covered by pipeline tests.
  const capability = Object.freeze({});
  const accountIds = [...new Set(orders.map((order) => order.tradingAccountId))];
  const updates: string[][] = [];
  const marketData = {
    start: () => Promise.resolve(),
    updateRequiredSymbols: (symbols: readonly string[]) => {
      updates.push([...symbols]);
    },
    isReady: () => true,
    isReadyForAcceptedTick: (candidate: unknown) => candidate === capability,
    reconcile: () => true,
    onStateChange: () => () => undefined,
    stopAccepting: () => undefined,
    stop: () => Promise.resolve(),
  };
  const runtime = new EngineRuntime(
    "pending-trigger-test",
    {
      load: () =>
        Promise.resolve({
          accounts: accountIds.map((accountId) =>
            account(
              accountId,
              orders.filter((order) => order.tradingAccountId === accountId),
            ),
          ),
          hydratedAt: NOW,
        }),
      ping: () => Promise.resolve(true),
    },
    { acquire: () => Promise.resolve(true), release: () => Promise.resolve() },
    marketData,

    { now: () => new Date(NOW) },
  );
  const persistence = new MemoryPendingTriggerPersistence(orders);
  const service = new PendingTriggerService({
    ...(newsWindow ? { newsWindow } : {}),
    runtime,
    persistence,
    clock: { now: () => new Date(NOW) } satisfies Clock,
  });
  return {
    runtime,
    persistence,
    updates,
    service: {
      onAcceptedTick: (quote: Parameters<PendingTriggerService["onAcceptedTick"]>[0]) =>
        service.onAcceptedTick(quote, capability),
    },
  };
}

const qualifyingQuote = Object.freeze({ symbol: "NAS100", bid: "100", ask: "101" });

describe("PENDING LIMIT/STOP trigger orchestration", () => {
  it("evaluation pending execution never consults funded calendar authority", async () => {
    let calls = 0;
    const test = harness([pending("evaluation-news")], {
      enforce: () => {
        calls++;
        return Promise.reject(new Error("must not consult"));
      },
    });
    await test.runtime.start();
    await expect(test.service.onAcceptedTick(qualifyingQuote)).resolves.toMatchObject({
      triggered: 1,
    });
    expect(calls).toBe(0);
    await test.runtime.stop();
  });

  it.each([
    ["BUY LIMIT", pending("buy-limit")],
    ["SELL LIMIT", pending("sell-limit", { side: "SELL", requestedPrice: "100" })],
    ["BUY STOP", pending("buy-stop", { orderType: "STOP" })],
    ["SELL STOP", pending("sell-stop", { orderType: "STOP", side: "SELL", requestedPrice: "100" })],
  ])("durably triggers %s before removing it from hot state", async (_label, order) => {
    const test = harness([order]);
    await test.runtime.start();
    await expect(test.service.onAcceptedTick(qualifyingQuote)).resolves.toMatchObject({
      candidates: 1,
      dispatched: 1,
      triggered: 1,
    });
    expect(test.persistence.states.get(order.id)).toBe("TRIGGERED");
    expect(test.runtime.hotState?.getPendingOrder(order.id)).toBeUndefined();
    expect(test.persistence.calls).toHaveLength(1);
    expect(test.persistence.calls[0]).not.toHaveProperty("executionPrice");
    await test.runtime.stop();
  });

  it("does no durable or hot-state work for a non-trigger tick", async () => {
    const order = pending("not-triggered", { requestedPrice: "99" });
    const test = harness([order]);
    await test.runtime.start();
    const startupUpdates = test.updates.map((symbols) => [...symbols]);
    expect(startupUpdates).toEqual([["NAS100"]]);
    await expect(test.service.onAcceptedTick(qualifyingQuote)).resolves.toMatchObject({
      candidates: 1,
      dispatched: 0,
      triggered: 0,
    });
    expect(test.persistence.calls).toEqual([]);
    expect(test.persistence.states.get(order.id)).toBe("PENDING");
    expect(test.runtime.hotState?.getPendingOrder(order.id)).toEqual(order);
    expect(test.updates).toEqual(startupUpdates);
    await test.runtime.stop();
  });

  it("uses crossing semantics once a prior quote was observed", async () => {
    const order = pending("crossing", { orderType: "STOP", requestedPrice: "105" });
    const test = harness([order]);
    await test.runtime.start();
    await test.service.onAcceptedTick({ symbol: "NAS100", bid: "100", ask: "101" });
    await test.service.onAcceptedTick({ symbol: "NAS100", bid: "104", ask: "105" });
    expect(test.persistence.calls.map((input) => input.orderId)).toEqual([order.id]);
    await test.runtime.stop();
  });

  it("evaluates only the exact-symbol hot index", async () => {
    const nasdaq = pending("nasdaq");
    const euro = pending("euro", {
      tradingAccountId: "account-2",
      symbol: "EURUSD",
      requestedPrice: "1.2",
    });
    const test = harness([nasdaq, euro]);
    await test.runtime.start();
    await test.service.onAcceptedTick(qualifyingQuote);
    expect(test.persistence.calls.map((input) => input.orderId)).toEqual([nasdaq.id]);
    expect(test.runtime.hotState?.getPendingOrder(euro.id)).toEqual(euro);
    await test.runtime.stop();
  });

  it("serializes multiple triggered orders for one account", async () => {
    const orders = [pending("one"), pending("two")];
    const test = harness(orders);
    await test.runtime.start();
    await test.service.onAcceptedTick(qualifyingQuote);
    expect(test.persistence.maxSameAccountConcurrency).toBe(1);
    expect(test.persistence.calls).toHaveLength(2);
    await test.runtime.stop();
  });

  it("does not activate an order while its account's risk evidence is fenced", async () => {
    const orders = [pending("fenced"), pending("healthy", { tradingAccountId: "account-2" })];
    const test = harness(orders);
    await test.runtime.start();
    test.runtime.useAccountRiskFence({
      pendingBreachClaim: () => false,
      newExposureRestriction: (accountId) =>
        accountId === orders[0]!.tradingAccountId ? "ACCOUNT_RISK_UNAVAILABLE" : null,
    });
    await expect(test.service.onAcceptedTick(qualifyingQuote)).resolves.toMatchObject({
      candidates: 2,
      triggered: 1,
    });
    expect(test.persistence.calls.map((call) => call.orderId)).toEqual([orders[1]!.id]);
    // The crossing is retained, so activation proceeds once the evidence is complete.
    test.runtime.useAccountRiskFence({
      pendingBreachClaim: () => false,
      newExposureRestriction: () => null,
    });
    await expect(test.service.onAcceptedTick(qualifyingQuote)).resolves.toMatchObject({
      triggered: 1,
    });
    await test.runtime.stop();
  });

  it("allows multiple accounts on one symbol to progress independently", async () => {
    const orders = [pending("one"), pending("two", { tradingAccountId: "account-2" })];
    const test = harness(orders);
    await test.runtime.start();
    await test.service.onAcceptedTick(qualifyingQuote);
    expect(test.persistence.maxGlobalConcurrency).toBe(2);
    expect(test.persistence.calls).toHaveLength(2);
    await test.runtime.stop();
  });

  it("coalesces duplicate qualifying ticks while a durable trigger is in flight", async () => {
    const order = pending("duplicate");
    const test = harness([order]);
    await test.runtime.start();
    const blocked = test.persistence.block();
    const first = test.service.onAcceptedTick(qualifyingQuote);
    await blocked.entered;
    await expect(test.service.onAcceptedTick(qualifyingQuote)).resolves.toMatchObject({
      dispatched: 0,
    });
    blocked.release();
    await first;
    expect(test.persistence.calls).toHaveLength(1);
    expect(test.persistence.states.get(order.id)).toBe("TRIGGERED");
    await test.runtime.stop();
  });

  it("keeps hot state behind durability and retries a failed trigger on a later tick", async () => {
    const order = pending("retry");
    const test = harness([order]);
    await test.runtime.start();
    const blocked = test.persistence.block();
    const triggering = test.service.onAcceptedTick(qualifyingQuote);
    await blocked.entered;
    expect(test.runtime.hotState?.getPendingOrder(order.id)).toEqual(order);
    expect(test.persistence.states.get(order.id)).toBe("PENDING");
    test.persistence.failures.add(order.id);
    blocked.release();
    await expect(triggering).rejects.toBeInstanceOf(OrderPersistenceFailure);
    expect(test.runtime.hotState?.getPendingOrder(order.id)).toEqual(order);

    test.persistence.failures.clear();
    await test.service.onAcceptedTick(qualifyingQuote);
    expect(test.persistence.states.get(order.id)).toBe("TRIGGERED");
    expect(test.runtime.hotState?.getPendingOrder(order.id)).toBeUndefined();
    expect(test.persistence.calls).toHaveLength(2);
    await test.runtime.stop();
  });

  it("lets cancellation win without a competing trigger transition", async () => {
    const order = pending("cancel-wins");
    const test = harness([order]);
    await test.runtime.start();
    let entered: (() => void) | undefined;
    let release: (() => void) | undefined;
    const enteredCancel = new Promise<void>((resolve) => (entered = resolve));
    const cancelGate = new Promise<void>((resolve) => (release = resolve));
    const cancellation = test.runtime.executeAccountCommand(order.tradingAccountId, async () => {
      entered?.();
      await cancelGate;
      expect(test.persistence.cancel(order.id)).toBe("CANCELLED");
      test.runtime.hotState?.removePendingOrder(order.id, order.tradingAccountId);
    });
    await enteredCancel;
    const triggering = test.service.onAcceptedTick(qualifyingQuote);
    release?.();
    await Promise.all([cancellation, triggering]);
    expect(test.persistence.states.get(order.id)).toBe("CANCELLED");
    expect(test.persistence.calls).toEqual([]);
    expect(test.runtime.hotState?.getPendingOrder(order.id)).toBeUndefined();
    await test.runtime.stop();
  });

  it("lets a durable trigger win before a queued cancellation", async () => {
    const order = pending("trigger-wins");
    const test = harness([order]);
    await test.runtime.start();
    const blocked = test.persistence.block();
    const triggering = test.service.onAcceptedTick(qualifyingQuote);
    await blocked.entered;
    const cancellation = test.runtime.executeAccountCommand(order.tradingAccountId, () =>
      Promise.resolve(test.persistence.cancel(order.id)),
    );
    blocked.release();
    await triggering;
    await expect(cancellation).resolves.toBe("NOT_PENDING");
    expect(test.persistence.states.get(order.id)).toBe("TRIGGERED");
    expect(test.runtime.hotState?.getPendingOrder(order.id)).toBeUndefined();
    await test.runtime.stop();
  });

  it("does nothing while the runtime is not ready", async () => {
    const order = pending("not-ready");
    const test = harness([order]);
    await expect(test.service.onAcceptedTick(qualifyingQuote)).resolves.toEqual({
      candidates: 0,
      dispatched: 0,
      triggered: 0,
    });
    expect(test.persistence.calls).toEqual([]);
  });
});
