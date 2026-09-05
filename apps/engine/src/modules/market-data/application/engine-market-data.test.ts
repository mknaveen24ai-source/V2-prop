import {
  createLaunchSymbolRegistry,
  MockMarketDataProvider,
  type MarketDataProvider,
  type MarketDataProviderStatus,
  type MarketDataStateHandler,
  type MarketDataTickHandler,
} from "@propfirm/providers";
import type { Clock } from "@propfirm/shared/time";
import { describe, expect, it } from "vitest";
import { QuoteStore } from "../domain/index.js";
import {
  EngineMarketData,
  TradableQuoteUnavailableError,
  type MarketDataScheduler,
  type ScheduledTask,
} from "./engine-market-data.js";

class MutableClock implements Clock {
  constructor(readonly date = new Date("2026-09-03T12:00:00.000Z")) {}

  now(): Date {
    return new Date(this.date);
  }

  advance(milliseconds: number): void {
    this.date.setTime(this.date.getTime() + milliseconds);
  }
}

class FakeScheduler implements MarketDataScheduler {
  readonly tasks: Array<{ delay: number; task: () => void; cancelled: boolean }> = [];

  schedule(delay: number, task: () => void): ScheduledTask {
    const scheduled = { delay, task, cancelled: false };
    this.tasks.push(scheduled);
    return { cancel: () => (scheduled.cancelled = true) };
  }

  runNext(): void {
    const scheduled = this.tasks.find((task) => !task.cancelled);
    if (scheduled === undefined) throw new Error("No scheduled task");
    scheduled.cancelled = true;
    scheduled.task();
  }
}

class InitiallyFailingProvider implements MarketDataProvider {
  attempts = 0;
  readonly delegate = new MockMarketDataProvider();

  connect(): Promise<void> {
    this.attempts += 1;
    return this.attempts === 1 ? Promise.reject(new Error("offline")) : this.delegate.connect();
  }

  disconnect(): Promise<void> {
    return this.delegate.disconnect();
  }

  subscribe(symbols: readonly string[]): Promise<void> {
    return this.delegate.subscribe(symbols);
  }

  unsubscribe(symbols: readonly string[]): Promise<void> {
    return this.delegate.unsubscribe(symbols);
  }

  onTick(handler: MarketDataTickHandler): () => void {
    return this.delegate.onTick(handler);
  }

  onStateChange(handler: MarketDataStateHandler): () => void {
    return this.delegate.onStateChange(handler);
  }

  status(): MarketDataProviderStatus {
    return this.delegate.status();
  }
}

class DelayedTickProvider extends MockMarketDataProvider {
  tickHandler: MarketDataTickHandler | undefined;

  override onTick(handler: MarketDataTickHandler): () => void {
    this.tickHandler = handler;
    const unsubscribe = super.onTick(handler);
    return () => {
      this.tickHandler = undefined;
      unsubscribe();
    };
  }

  emitDelayed(tick: Parameters<MarketDataTickHandler>[0]): void | Promise<void> {
    return this.tickHandler?.(tick);
  }
}

function createMarketData(
  provider: MarketDataProvider,
  clock: MutableClock,
  scheduler = new FakeScheduler(),
  onAcceptedTick?: () => void | Promise<void>,
  staleAfterMillisecondsByAssetClass = { FOREX: 30_000, METAL: 30_000, INDEX: 30_000 },
) {
  const registry = createLaunchSymbolRegistry();
  const staleAfterMillisecondsBySymbol = Object.fromEntries(
    registry.entries.map((entry) => [
      entry.canonicalSymbol,
      staleAfterMillisecondsByAssetClass[entry.assetClass],
    ]),
  );
  const quoteStore = new QuoteStore({
    canonicalSymbols: registry.entries.map((entry) => entry.canonicalSymbol),
    staleAfterMillisecondsBySymbol,
    futureToleranceMilliseconds: 5_000,
    maximumSpreadBasisPoints: "100",
    maximumJumpBasisPoints: "1000",
  });
  return {
    scheduler,
    quoteStore,
    marketData: new EngineMarketData({
      provider,
      registry,
      configuredCanonicalSymbols: registry.entries.map((entry) => entry.canonicalSymbol),
      quoteStore,
      clock,
      scheduler,
      initialRetryMilliseconds: 1_000,
      maximumRetryMilliseconds: 8_000,
      ...(onAcceptedTick === undefined ? {} : { onAcceptedTick }),
    }),
  };
}

async function emit(
  provider: MockMarketDataProvider,
  clock: MutableClock,
  symbol: string,
  bid = "1.1",
  ask = "1.1001",
): Promise<void> {
  await provider.emitTick({
    symbol,
    rawSymbol: symbol,
    bid,
    ask,
    providerTimestamp: clock.now().toISOString(),
    receivedTimestamp: clock.now().toISOString(),
  });
  await new Promise<void>((resolve) => queueMicrotask(resolve));
}

describe("Engine market-data lifecycle", () => {
  it("requires a fresh safe current-feed quote for the exact requested canonical symbol", async () => {
    const clock = new MutableClock();
    const provider = new MockMarketDataProvider();
    const { marketData } = createMarketData(provider, clock);
    await marketData.start([]);
    expect(marketData.reconcile()).toBe(true);

    expect(() => marketData.requireTradableQuote("NAS100")).toThrowError(
      TradableQuoteUnavailableError,
    );
    await emit(provider, clock, "EURUSD");
    expect(() => marketData.requireTradableQuote("NAS100")).toThrowError(
      TradableQuoteUnavailableError,
    );

    await emit(provider, clock, "NAS100", "20000", "20000.1");
    expect(marketData.requireTradableQuote("NAS100")).toMatchObject({
      symbol: "NAS100",
      feedInstanceId: "mock-1",
    });
    clock.advance(30_001);
    expect(() => marketData.requireTradableQuote("NAS100")).toThrowError(
      TradableQuoteUnavailableError,
    );

    provider.simulateRecovering();
    expect(() => marketData.requireTradableQuote("NAS100")).toThrowError(
      TradableQuoteUnavailableError,
    );
    provider.simulateReconnect();
    expect(() => marketData.requireTradableQuote("NAS100")).toThrowError(
      TradableQuoteUnavailableError,
    );
  });

  it("rejects unsafe spread state at the order quote seam", async () => {
    const clock = new MutableClock();
    const provider = new MockMarketDataProvider();
    const { marketData } = createMarketData(provider, clock);
    await marketData.start([]);
    await emit(provider, clock, "EURUSD", "1", "1.02");

    try {
      marketData.requireTradableQuote("EURUSD");
      expect.fail("abnormal spread must not be tradable");
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(TradableQuoteUnavailableError);
      expect((error as TradableQuoteUnavailableError).reason).toBe("UNSAFE_SPREAD");
    }
  });

  it("requires fresh quotes only for symbols used by hydrated positions/orders", async () => {
    const clock = new MutableClock();
    const provider = new MockMarketDataProvider();
    const { marketData } = createMarketData(provider, clock);
    await marketData.start(["EURUSD", "XAUUSD"]);
    expect(provider.status().desiredSubscriptions).toHaveLength(30);
    expect(marketData.reconcile()).toBe(false);

    await emit(provider, clock, "EURUSD");
    expect(marketData.reconcile()).toBe(false);
    await emit(provider, clock, "XAUUSD", "2000", "2000.1");
    expect(marketData.reconcile()).toBe(true);
    expect(marketData.status().symbolStates).toMatchObject({
      EURUSD: "LIVE",
      XAUUSD: "LIVE",
      NAS100: "DISCONNECTED",
    });

    clock.advance(30_001);
    expect(marketData.isReady()).toBe(false);
    expect(marketData.status().symbolStates).toMatchObject({ EURUSD: "STALE", XAUUSD: "STALE" });
  });

  it("keeps alias-sensitive subscriptions, readiness and Mock ticks canonical", async () => {
    const clock = new MutableClock();
    const provider = new MockMarketDataProvider();
    const { marketData, quoteStore } = createMarketData(provider, clock);
    await marketData.start(["NAS100", "GER40", "FRA40"]);

    expect(provider.status().desiredSubscriptions).toContain("NAS100");
    expect(provider.status().desiredSubscriptions).not.toEqual(
      expect.arrayContaining(["USTEC", "DE30", "FR40"]),
    );
    await emit(provider, clock, "NAS100", "20000", "20000.1");
    await emit(provider, clock, "GER40", "18000", "18000.1");
    await emit(provider, clock, "FRA40", "8000", "8000.1");

    expect(quoteStore.get("NAS100")?.symbol).toBe("NAS100");
    expect(marketData.reconcile()).toBe(true);
    expect(marketData.status().provider.activeSubscriptions).not.toEqual(
      expect.arrayContaining(["USTEC", "DE30", "FR40"]),
    );
  });

  it("keeps symbol health independent and requires fresh current-feed quotes after reconnect", async () => {
    const clock = new MutableClock();
    const provider = new MockMarketDataProvider();
    const { marketData } = createMarketData(provider, clock);
    await marketData.start(["EURUSD"]);
    await emit(provider, clock, "EURUSD");
    await emit(provider, clock, "XAUUSD", "2000", "2000.1");
    expect(marketData.reconcile()).toBe(true);

    clock.advance(20_000);
    await emit(provider, clock, "EURUSD", "1.11", "1.1101");
    clock.advance(10_001);
    expect(marketData.status().symbolStates).toMatchObject({ EURUSD: "LIVE", XAUUSD: "STALE" });
    expect(marketData.isReady()).toBe(true);

    provider.simulateRecovering();
    provider.simulateReconnect();
    expect(marketData.reconcile()).toBe(false);
    await emit(provider, clock, "EURUSD", "1.12", "1.1201");
    expect(marketData.reconcile()).toBe(true);
  });

  it("accepts a lower-timestamp new-feed baseline and ignores a delayed old-feed tick", async () => {
    const clock = new MutableClock();
    const provider = new DelayedTickProvider();
    const { marketData, quoteStore } = createMarketData(provider, clock);
    await marketData.start(["EURUSD"]);
    await emit(provider, clock, "EURUSD");
    expect(quoteStore.get("EURUSD")).toMatchObject({ feedInstanceId: "mock-1", bid: "1.1" });

    provider.simulateRecovering();
    provider.simulateReconnect();
    await provider.emitTick({
      symbol: "EURUSD",
      rawSymbol: "EURUSD",
      bid: "1.2",
      ask: "1.2001",
      providerTimestamp: "2026-09-03T11:59:59.900Z",
      receivedTimestamp: clock.now().toISOString(),
    });
    await new Promise<void>((resolve) => queueMicrotask(resolve));
    expect(quoteStore.get("EURUSD")).toMatchObject({
      feedInstanceId: "mock-2",
      bid: "1.2",
      normalizedSequence: 1n,
    });
    expect(marketData.reconcile()).toBe(true);

    await provider.emitDelayed({
      symbol: "EURUSD",
      rawSymbol: "EURUSD",
      bid: "9",
      ask: "9.1",
      providerTimestamp: clock.now().toISOString(),
      receivedTimestamp: clock.now().toISOString(),
      providerId: "mock",
      feedInstanceId: "mock-1",
    });
    await new Promise<void>((resolve) => queueMicrotask(resolve));

    expect(quoteStore.get("EURUSD")).toMatchObject({ feedInstanceId: "mock-2", bid: "1.2" });
    expect(marketData.status().statistics.ticksAccepted).toBe(2);
    expect(marketData.isReady()).toBe(true);
  });

  it("schedules freshness against the earliest required-symbol expiry", async () => {
    const clock = new MutableClock();
    const provider = new MockMarketDataProvider();
    const { marketData, scheduler } = createMarketData(provider, clock);
    await marketData.start(["EURUSD", "XAUUSD"]);
    await emit(provider, clock, "EURUSD");
    clock.advance(20_000);
    await emit(provider, clock, "XAUUSD", "2000", "2000.1");
    expect(marketData.reconcile()).toBe(true);

    const freshness = scheduler.tasks.find((task) => !task.cancelled);
    expect(freshness?.delay).toBe(10_001);
    clock.advance(10_001);
    scheduler.runNext();
    expect(marketData.isReady()).toBe(false);
  });

  it("schedules freshness using each required symbol's asset-class threshold", async () => {
    const clock = new MutableClock();
    const provider = new MockMarketDataProvider();
    const scheduler = new FakeScheduler();
    const { marketData } = createMarketData(provider, clock, scheduler, undefined, {
      FOREX: 10_000,
      METAL: 20_000,
      INDEX: 40_000,
    });
    await marketData.start(["EURUSD", "XAUUSD", "NAS100"]);
    await emit(provider, clock, "EURUSD");
    clock.advance(2_000);
    await emit(provider, clock, "XAUUSD", "2000", "2000.1");
    await emit(provider, clock, "NAS100", "20000", "20000.1");
    expect(marketData.reconcile()).toBe(true);

    const freshness = scheduler.tasks.find((task) => !task.cancelled);
    expect(freshness?.delay).toBe(8_001);
    clock.advance(8_001);
    scheduler.runNext();
    expect(marketData.isReady()).toBe(false);
    expect(marketData.status().symbolStates).toMatchObject({
      EURUSD: "STALE",
      XAUUSD: "LIVE",
      NAS100: "LIVE",
    });
  });

  it("backs off initial connection failure and cancels retries during stop", async () => {
    const clock = new MutableClock();
    const provider = new InitiallyFailingProvider();
    const { marketData, scheduler } = createMarketData(provider, clock);
    await marketData.start([]);
    expect(provider.attempts).toBe(1);
    expect(scheduler.tasks[0]?.delay).toBe(1_000);
    scheduler.runNext();
    await new Promise<void>((resolve) => queueMicrotask(resolve));
    expect(provider.attempts).toBe(2);
    expect(marketData.reconcile()).toBe(true);

    provider.delegate.simulateRecovering();
    const retry = scheduler.tasks.find((task) => !task.cancelled);
    expect(retry).toBeDefined();
    marketData.stopAccepting();
    expect(retry?.cancelled).toBe(true);
    await marketData.stop();
  });

  it("cancels a scheduled initial-connect retry when stopped", async () => {
    const clock = new MutableClock();
    const provider = new InitiallyFailingProvider();
    const { marketData, scheduler } = createMarketData(provider, clock);
    await marketData.start([]);
    const retry = scheduler.tasks[0];

    expect(provider.attempts).toBe(1);
    expect(retry?.cancelled).toBe(false);
    await marketData.stop();

    expect(retry?.cancelled).toBe(true);
    expect(provider.attempts).toBe(1);
    expect(provider.status().connectionState).toBe("DISCONNECTED");
  });

  it("blocks readiness for abnormal spread but retains a normal-spread jump as diagnostic", async () => {
    const clock = new MutableClock();
    const provider = new MockMarketDataProvider();
    const { marketData } = createMarketData(provider, clock);
    await marketData.start(["EURUSD"]);
    await emit(provider, clock, "EURUSD", "1", "1.02");
    expect(marketData.status().symbolStates["EURUSD"]).toBe("DEGRADED");
    expect(marketData.reconcile()).toBe(false);

    clock.advance(1);
    await emit(provider, clock, "EURUSD", "2", "2.0001");
    expect(marketData.status().symbolStates["EURUSD"]).toBe("DEGRADED");
    expect(marketData.reconcile()).toBe(true);
  });

  it("fails readiness closed when authoritative accepted-tick processing rejects", async () => {
    const clock = new MutableClock();
    const provider = new MockMarketDataProvider();
    const { marketData } = createMarketData(provider, clock, undefined, () =>
      Promise.reject(new Error("authoritative processing failed")),
    );
    await marketData.start(["EURUSD"]);
    await emit(provider, clock, "EURUSD");

    expect(marketData.reconcile()).toBe(false);
    expect(marketData.status().statistics.processingFailures).toBe(1);
  });

  it("delivers every accepted tick, rejects invalid ordering and drains accepted work on stop", async () => {
    const clock = new MutableClock();
    const provider = new MockMarketDataProvider();
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let accepted = 0;
    const { marketData } = createMarketData(provider, clock, undefined, async () => {
      accepted += 1;
      await gate;
    });
    await marketData.start(["EURUSD"]);
    await provider.emitTick({
      symbol: "EURUSD",
      rawSymbol: "EURUSD",
      bid: "1.1",
      ask: "1.2",
      providerTimestamp: clock.now().toISOString(),
      receivedTimestamp: clock.now().toISOString(),
    });
    const stopping = marketData.stop();
    let stopped = false;
    void stopping.then(() => (stopped = true));
    await Promise.resolve();
    expect(stopped).toBe(false);
    expect(accepted).toBe(1);
    release?.();
    await stopping;
    expect(marketData.status().provider.connectionState).toBe("DISCONNECTED");
  });
});
