import { createLaunchSymbolRegistry, MockMarketDataProvider } from "@propfirm/providers";
import type { Clock } from "@propfirm/shared/time";
import { describe, expect, it } from "vitest";
import { EngineMarketData, QuoteStore } from "../../market-data/index.js";
import { EngineRuntime, EngineRuntimeUnavailableError } from "../../runtime/application/index.js";
import { createHydratedAccountFixture } from "../../runtime/domain/engine-hot-state.fixture.js";
import type { HydratedPendingOrder } from "../../runtime/domain/index.js";
import { PendingTriggerService } from "./pending-trigger-service.js";
import { OrderPersistenceFailure } from "./ports.js";
import type {
  PendingTriggerPersistencePort,
  TriggerPendingOrderInput,
  TriggerPendingOrderPersistenceResult,
} from "./ports.js";

const NOW = new Date("2026-09-10T12:00:00.000Z");

class FixedClock implements Clock {
  now(): Date {
    return new Date(NOW);
  }
}

const pendingOrder: HydratedPendingOrder = Object.freeze({
  id: "pending-eurusd",
  tradingAccountId: "account-1",
  orderType: "LIMIT",
  side: "BUY",
  symbol: "EURUSD",
  requestedVolume: "1",
  requestedPrice: "1.1",
  stopLoss: null,
  takeProfit: null,
  version: 0n,
});

class PipelineTriggerPersistence implements PendingTriggerPersistencePort {
  readonly calls: TriggerPendingOrderInput[] = [];
  fail = false;
  #gate: Promise<void> | undefined;
  #releaseGate: (() => void) | undefined;
  #entered: (() => void) | undefined;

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
    this.#entered?.();
    this.#entered = undefined;
    await this.#gate;
    if (this.fail) throw new OrderPersistenceFailure("Injected trigger failure");
    return {
      outcome: "TRIGGERED",
      order: {
        id: pendingOrder.id,
        accountId: pendingOrder.tradingAccountId,
        clientCommandId: "pending-command",
        orderType: pendingOrder.orderType,
        side: pendingOrder.side,
        symbol: pendingOrder.symbol,
        requestedVolume: pendingOrder.requestedVolume,
        requestedPrice: pendingOrder.requestedPrice,
        stopLoss: pendingOrder.stopLoss,
        takeProfit: pendingOrder.takeProfit,
        status: "TRIGGERED",
        createdAt: NOW,
        activatedAt: null,
        triggeredAt: input.triggeredAt,
        filledAt: null,
        cancelledAt: null,
        rejectedAt: null,
        rejectionCode: null,
        version: 1n,
      },
    };
  }
}

class PipelineOwnership {
  releaseCount = 0;

  acquire(): Promise<boolean> {
    return Promise.resolve(true);
  }

  release(): Promise<void> {
    this.releaseCount += 1;
    return Promise.resolve();
  }
}

function pipeline(callback?: (capability: object) => void | Promise<void>) {
  const clock = new FixedClock();
  const provider = new MockMarketDataProvider();
  const registry = createLaunchSymbolRegistry();
  const persistence = new PipelineTriggerPersistence();
  const callbackErrors: unknown[] = [];
  const capabilities: object[] = [];
  const ownership = new PipelineOwnership();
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
    onAcceptedTick: async (quote, capability) => {
      capabilities.push(capability);
      try {
        await callback?.(capability);
        await pendingTriggerService.onAcceptedTick(quote, capability);
      } catch (error: unknown) {
        callbackErrors.push(error);
        throw error;
      }
    },
  });
  const runtime = new EngineRuntime(
    "pending-trigger-pipeline",
    {
      load: () =>
        Promise.resolve({
          accounts: [
            {
              ...createHydratedAccountFixture("account-1", NOW.toISOString().slice(0, 10)),
              positions: [],
              pendingOrders: [pendingOrder],
              acceptedOrders: [],
            },
          ],
          hydratedAt: NOW,
        }),
      ping: () => Promise.resolve(true),
    },
    ownership,
    marketData,

    { now: () => new Date(NOW) },
  );
  const pendingTriggerService = new PendingTriggerService({ runtime, persistence, clock });
  return { capabilities, callbackErrors, marketData, ownership, persistence, provider, runtime };
}

function gate() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

function startEmit(provider: MockMarketDataProvider, bid: string, ask: string): Promise<void> {
  return provider.emitTick({
    symbol: "EURUSD",
    rawSymbol: "EURUSD",
    bid,
    ask,
    providerTimestamp: NOW.toISOString(),
    receivedTimestamp: NOW.toISOString(),
  });
}

async function emit(provider: MockMarketDataProvider, bid: string, ask: string): Promise<void> {
  await startEmit(provider, bid, ask);
  await new Promise<void>((resolve) => setImmediate(resolve));
}

describe("production pending-trigger pipeline", () => {
  it("does not let an active capability bypass a missing instrument quote or provider disconnect", async () => {
    const held = gate();
    const test = pipeline(() => held.promise);
    await test.runtime.start();
    const tick = startEmit(test.provider, "1.2", "1.21");
    await expect.poll(() => test.capabilities.length).toBe(1);
    const capability = test.capabilities[0];
    expect(test.marketData.isReadyForAcceptedTick(capability)).toBe(true);
    test.marketData.updateRequiredSymbols(["EURUSD", "NAS100"]);
    // An unrelated missing NAS100 quote no longer blocks this EURUSD-only account...
    await expect(
      test.runtime.executeAcceptedTickAccountCommand(capability, "account-1", () =>
        Promise.resolve("processed"),
      ),
    ).resolves.toBe("processed");
    // ...but exposure in NAS100 itself still requires a genuine NAS100 quote.
    expect(() => test.runtime.assertAccountReadyForNewExposure("account-1", "NAS100")).toThrow(
      expect.objectContaining({ reason: "ACCOUNT_RISK_UNAVAILABLE" }) as unknown,
    );
    test.marketData.updateRequiredSymbols(["EURUSD"]);
    expect(test.marketData.isReadyForAcceptedTick(capability)).toBe(true);
    await test.provider.disconnect();
    expect(() =>
      test.runtime.executeAcceptedTickAccountCommand(capability, "account-1", () =>
        Promise.resolve(),
      ),
    ).toThrowError(EngineRuntimeUnavailableError);
    held.release();
    await tick;
    await test.runtime.stop();
  });

  it("rejects fake, missing, primitive and wrong-authority capabilities during a real callback", async () => {
    const held = gate();
    const test = pipeline(() => held.promise);
    const other = pipeline(() => held.promise);
    await test.runtime.start();
    await other.runtime.start();
    const tick = startEmit(test.provider, "1.2", "1.21");
    const otherTick = startEmit(other.provider, "1.2", "1.21");
    await expect.poll(() => test.capabilities.length).toBe(1);
    await expect.poll(() => other.capabilities.length).toBe(1);
    try {
      for (const invalid of [undefined, null, {}, 1, "capability", other.capabilities[0]]) {
        expect(() =>
          test.runtime.executeAcceptedTickAccountCommand(invalid, "account-1", () =>
            Promise.resolve(),
          ),
        ).toThrowError(EngineRuntimeUnavailableError);
      }
      await expect(
        test.runtime.executeAcceptedTickAccountCommand(test.capabilities[0], "account-1", () =>
          Promise.resolve("valid"),
        ),
      ).resolves.toBe("valid");
    } finally {
      held.release();
      await Promise.all([tick, otherTick]);
      await Promise.all([test.runtime.stop(), other.runtime.stop()]);
    }
  });

  it("keeps ordered tick capabilities independent and expires each without leaking privilege", async () => {
    const gates = [gate(), gate()];
    let index = 0;
    const test = pipeline(() => gates[index++]!.promise);
    await test.runtime.start();
    const first = startEmit(test.provider, "1.2", "1.21");
    const second = startEmit(test.provider, "1.22", "1.23");
    await expect.poll(() => test.capabilities.length).toBe(1);
    const a = test.capabilities[0];
    expect(test.marketData.isReadyForAcceptedTick(a)).toBe(true);
    expect(test.marketData.status().statistics.acceptedTickQueueDepth).toBe(2);

    gates[0]!.release();
    await expect.poll(() => test.marketData.isReadyForAcceptedTick(a)).toBe(false);
    await expect.poll(() => test.capabilities.length).toBe(2);
    const b = test.capabilities[1];
    expect(a).not.toBe(b);
    expect(test.marketData.isReadyForAcceptedTick(b)).toBe(true);
    expect(() =>
      test.runtime.executeAcceptedTickAccountCommand(a, "account-1", () => Promise.resolve()),
    ).toThrowError(EngineRuntimeUnavailableError);
    gates[1]!.release();
    await Promise.all([first, second]);
    await expect.poll(() => test.marketData.isReadyForAcceptedTick(b)).toBe(false);
    expect(test.marketData.isReadyForAcceptedTick(a)).toBe(false);
    expect(() =>
      test.runtime.executeAcceptedTickAccountCommand(b, "account-1", () => Promise.resolve()),
    ).toThrowError(EngineRuntimeUnavailableError);
    test.marketData.stopAccepting();
    expect(() =>
      test.runtime.executeAccountCommand("account-1", () => Promise.resolve()),
    ).toThrowError(EngineRuntimeUnavailableError);
    await test.runtime.stop();
  });

  it("invalidates capabilities after synchronous throws and asynchronous rejections", async () => {
    for (const callback of [
      () => {
        throw new Error("sync failure");
      },
      () => Promise.reject(new Error("async failure")),
    ]) {
      const test = pipeline(callback);
      await test.runtime.start();
      await expect(startEmit(test.provider, "1.09", "1.1")).rejects.toThrow(
        /sync failure|async failure/,
      );
      expect(test.marketData.status().statistics.processingFailures).toBe(1);
      expect(test.callbackErrors).toHaveLength(1);
      expect(test.marketData.isReadyForAcceptedTick(test.capabilities[0])).toBe(false);
      expect(() =>
        test.runtime.executeAcceptedTickAccountCommand(test.capabilities[0], "account-1", () =>
          Promise.resolve(),
        ),
      ).toThrowError(EngineRuntimeUnavailableError);
      expect(test.persistence.calls).toHaveLength(0);
      await test.runtime.stop();
    }
  });

  it("rechecks capability expiry after waiting in the account serializer", async () => {
    const callbackGate = gate();
    const commandGate = gate();
    const test = pipeline(() => callbackGate.promise);
    await test.runtime.start();
    const tick = startEmit(test.provider, "1.2", "1.21");
    await expect.poll(() => test.capabilities.length).toBe(1);
    const capability = test.capabilities[0];
    const entered = gate();
    const first = test.runtime.executeAcceptedTickAccountCommand(capability, "account-1", () => {
      entered.release();
      return commandGate.promise;
    });
    await entered.promise;
    let secondRan = false;
    const second = test.runtime.executeAcceptedTickAccountCommand(capability, "account-1", () => {
      secondRan = true;
      return Promise.resolve();
    });
    const rejected = expect(second).rejects.toBeInstanceOf(EngineRuntimeUnavailableError);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(secondRan).toBe(false);
    callbackGate.release();
    await tick;
    await expect.poll(() => test.marketData.isReadyForAcceptedTick(capability)).toBe(false);
    commandGate.release();
    await first;
    await rejected;
    expect(secondRan).toBe(false);
    await test.runtime.stop();
  });

  it("coalesces duplicate qualifying callbacks through the real pipeline", async () => {
    const test = pipeline();
    await test.runtime.start();
    const blocked = test.persistence.block();
    const first = startEmit(test.provider, "1.09", "1.1");
    await blocked.entered;
    const second = startEmit(test.provider, "1.08", "1.09");
    await Promise.resolve();
    expect(test.persistence.calls).toHaveLength(1);
    expect(test.runtime.hotState?.getPendingOrder(pendingOrder.id)).toEqual(pendingOrder);
    blocked.release();
    await Promise.all([first, second]);
    await expect
      .poll(() => test.runtime.hotState?.getPendingOrder(pendingOrder.id))
      .toBeUndefined();
    expect(test.persistence.calls).toHaveLength(1);
    await test.runtime.stop();
  });

  it("rejects ordinary commands while an accepted callback is held open", async () => {
    const test = pipeline();
    await test.runtime.start();
    await emit(test.provider, "1.2", "1.21");
    const blocked = test.persistence.block();
    const tick = startEmit(test.provider, "1.09", "1.1");
    await blocked.entered;
    try {
      expect.soft(test.marketData.isReady()).toBe(false);
      expect
        .soft(() => test.runtime.executeAccountCommand("account-1", () => Promise.resolve()))
        .toThrowError(EngineRuntimeUnavailableError);
    } finally {
      blocked.release();
      await tick;
      await test.runtime.stop();
    }
  });

  it("rejects the special path outside an accepted callback", async () => {
    const test = pipeline();
    await test.runtime.start();
    await emit(test.provider, "1.2", "1.21");
    try {
      expect(() =>
        test.runtime.executeAcceptedTickAccountCommand(undefined, "account-1", () =>
          Promise.resolve(),
        ),
      ).toThrowError(EngineRuntimeUnavailableError);
    } finally {
      await test.runtime.stop();
    }
  });

  it("allows a qualifying accepted tick to finish its serialized durable command", async () => {
    const test = pipeline();
    // Shared process authority is ready before any quote; quotes gate each operation.
    await expect(test.runtime.start()).resolves.toMatchObject({ phase: "READY", ready: true });

    await emit(test.provider, "1.2", "1.21");
    await expect.poll(() => test.runtime.status().ready).toBe(true);
    await emit(test.provider, "1.09", "1.1");

    expect.soft(test.persistence.calls).toHaveLength(1);
    expect.soft(test.runtime.hotState?.getPendingOrder(pendingOrder.id)).toBeUndefined();
    expect.soft(test.marketData.status().statistics.processingFailures).toBe(0);
    expect.soft(test.callbackErrors).toEqual([]);
    expect.soft(test.runtime.status()).toMatchObject({ phase: "READY", ready: true });
    await test.runtime.stop();
  });

  it("uses the first readiness-establishing qualifying tick", async () => {
    const test = pipeline();
    await expect(test.runtime.start()).resolves.toMatchObject({ phase: "READY", ready: true });

    await emit(test.provider, "1.09", "1.1");
    await expect.poll(() => test.persistence.calls.length).toBe(1);
    await expect.poll(() => test.runtime.status().ready).toBe(true);
    expect(test.runtime.hotState?.getPendingOrder(pendingOrder.id)).toBeUndefined();
    expect(test.marketData.status().statistics.processingFailures).toBe(0);
    expect(test.callbackErrors).toEqual([]);
    await test.runtime.stop();
  });

  it("keeps a first accepted non-trigger tick free of persistence and readiness failure", async () => {
    const test = pipeline();
    await test.runtime.start();
    await emit(test.provider, "1.2", "1.21");
    await expect.poll(() => test.runtime.status().ready).toBe(true);
    expect(test.persistence.calls).toEqual([]);
    expect(test.runtime.hotState?.getPendingOrder(pendingOrder.id)).toEqual(pendingOrder);
    expect(test.marketData.status().statistics.processingFailures).toBe(0);
    expect(test.callbackErrors).toEqual([]);
    await test.runtime.stop();
  });

  it("keeps new exposure rejected without its own quote and every command rejected when genuinely not ready", async () => {
    const test = pipeline();
    await expect(test.runtime.start()).resolves.toMatchObject({ phase: "READY", ready: true });
    expect(() => test.runtime.assertAccountReadyForNewExposure("account-1", "EURUSD")).toThrow(
      expect.objectContaining({ reason: "ACCOUNT_RISK_UNAVAILABLE" }) as unknown,
    );
    // A disconnected provider is shared authority loss: every ordinary command is refused.
    await test.provider.disconnect();
    await test.runtime.refreshReadiness();
    expect(test.runtime.status()).toMatchObject({ phase: "WAITING_FOR_MARKET_DATA", ready: false });
    expect(() =>
      test.runtime.executeAccountCommand("account-1", () => Promise.resolve()),
    ).toThrowError(EngineRuntimeUnavailableError);
    expect(test.persistence.calls).toEqual([]);
    await test.runtime.stop();
  });

  it("keeps genuine accepted-tick callback failures visible and fail closed", async () => {
    const test = pipeline();
    await test.runtime.start();
    await emit(test.provider, "1.2", "1.21");
    await expect.poll(() => test.runtime.status().ready).toBe(true);
    test.persistence.fail = true;

    await expect(startEmit(test.provider, "1.09", "1.1")).rejects.toBeInstanceOf(
      OrderPersistenceFailure,
    );
    await expect.poll(() => test.marketData.status().statistics.processingFailures).toBe(1);
    await expect.poll(() => test.runtime.status().phase).toBe("WAITING_FOR_MARKET_DATA");
    expect(test.persistence.calls).toHaveLength(1);
    expect(test.callbackErrors).toHaveLength(1);
    expect(test.callbackErrors[0]).toBeInstanceOf(OrderPersistenceFailure);
    expect(test.marketData.isReadyForAcceptedTick(test.capabilities.at(-1))).toBe(false);
    expect(test.runtime.hotState?.getPendingOrder(pendingOrder.id)).toEqual(pendingOrder);
    await test.runtime.stop();
  });

  it("drains admitted accepted-tick work during shutdown and rejects new commands", async () => {
    const test = pipeline();
    await test.runtime.start();
    await emit(test.provider, "1.2", "1.21");
    await expect.poll(() => test.runtime.status().ready).toBe(true);
    const blocked = test.persistence.block();

    const tick = startEmit(test.provider, "1.09", "1.1");
    await blocked.entered;
    const stopped = test.runtime.stop();
    expect(test.runtime.status()).toMatchObject({ phase: "STOPPING", ready: false });
    expect(test.ownership.releaseCount).toBe(0);
    expect(test.marketData.isReadyForAcceptedTick(test.capabilities.at(-1))).toBe(true);
    expect(() =>
      test.runtime.executeAccountCommand("account-1", () => Promise.resolve()),
    ).toThrowError(EngineRuntimeUnavailableError);

    blocked.release();
    await tick;
    await expect(stopped).resolves.toMatchObject({ phase: "STOPPED", ready: false });
    expect(test.marketData.isReadyForAcceptedTick(test.capabilities.at(-1))).toBe(false);
    expect(test.persistence.calls).toHaveLength(1);
    expect(test.ownership.releaseCount).toBe(1);
    expect(test.callbackErrors).toEqual([]);
  });
});
