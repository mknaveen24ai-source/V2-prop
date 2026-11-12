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
import { QuoteStore, type AcceptedQuote } from "../domain/index.js";
import { AcceptedTickPipeline } from "./accepted-tick-pipeline.js";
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

class RecoveryFailingProvider extends MockMarketDataProvider {
  connectAttempts = 0;
  recoveryFailuresRemaining: number;

  constructor(recoveryFailures: number) {
    super();
    this.recoveryFailuresRemaining = recoveryFailures;
  }

  override connect(): Promise<void> {
    this.connectAttempts += 1;
    if (this.connectAttempts > 1 && this.recoveryFailuresRemaining > 0) {
      this.recoveryFailuresRemaining -= 1;
      return Promise.reject(new Error("recovery connect failed"));
    }
    return super.connect();
  }
}

class CancellableRecoveryProvider extends MockMarketDataProvider {
  connectAttempts = 0;
  #pendingRecoveryConnect: (() => void) | undefined;

  override connect(): Promise<void> {
    this.connectAttempts += 1;
    if (this.connectAttempts === 1) return super.connect();
    return new Promise<void>((resolve) => {
      this.#pendingRecoveryConnect = resolve;
    });
  }

  override async disconnect(): Promise<void> {
    this.#pendingRecoveryConnect?.();
    this.#pendingRecoveryConnect = undefined;
    await super.disconnect();
  }
}

function createMarketData(
  provider: MarketDataProvider,
  clock: MutableClock,
  scheduler = new FakeScheduler(),
  onAcceptedTick?: (quote: AcceptedQuote, capability: object) => void | Promise<void>,
  staleAfterMillisecondsByAssetClass = { FOREX: 30_000, METAL: 30_000, INDEX: 30_000 },
  maximumAcceptedTickQueue?: number,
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
      retryJitter: () => 1,
      initialRetryMilliseconds: 1_000,
      maximumRetryMilliseconds: 8_000,
      ...(maximumAcceptedTickQueue === undefined ? {} : { maximumAcceptedTickQueue }),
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

async function flushLifecycle(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
}

function emitWithoutWaiting(
  provider: MockMarketDataProvider,
  clock: MutableClock,
  symbol: string,
  bid = "1.1",
  ask = "1.1001",
): Promise<void> {
  return provider.emitTick({
    symbol,
    rawSymbol: symbol,
    bid,
    ask,
    providerTimestamp: clock.now().toISOString(),
    receivedTimestamp: clock.now().toISOString(),
  });
}

describe("Engine market-data lifecycle", () => {
  it("reports bounded per-symbol stall and recovery only in verified open sessions", async () => {
    const clock = new MutableClock(),
      provider = new MockMarketDataProvider();
    const registry = createLaunchSymbolRegistry();
    const quoteStore = new QuoteStore({
      canonicalSymbols: ["EURUSD", "USDJPY"],
      staleAfterMillisecondsBySymbol: { EURUSD: 30000, USDJPY: 30000 },
      futureToleranceMilliseconds: 5000,
      maximumSpreadBasisPoints: "100",
      maximumJumpBasisPoints: "1000",
    });
    const events: unknown[] = [];
    let open = ["EURUSD", "USDJPY"];
    const marketData = new EngineMarketData({
      provider,
      registry,
      quoteStore,
      clock,
      configuredCanonicalSymbols: ["EURUSD", "USDJPY"],
      initialRetryMilliseconds: 1000,
      maximumRetryMilliseconds: 8000,
      scheduler: new FakeScheduler(),
      verifiedOpenSymbols: () => Promise.resolve(open),
      onFeedDiagnostic: (event) => events.push(event),
    });
    await marketData.start([]);
    await emit(provider, clock, "EURUSD");
    await emit(provider, clock, "USDJPY");
    await marketData.checkFeedDiagnostics();
    clock.advance(31000);
    await emit(provider, clock, "USDJPY");
    await marketData.checkFeedDiagnostics();
    await marketData.checkFeedDiagnostics();
    expect(events).toEqual([{ event: "SYMBOL_FEED_STALLED", symbol: "EURUSD" }]);
    expect(() => marketData.requireTradableQuote("EURUSD")).toThrow();
    expect(marketData.requireTradableQuote("USDJPY")).toBeDefined();
    await emit(provider, clock, "EURUSD");
    await marketData.checkFeedDiagnostics();
    expect(events).toEqual([
      { event: "SYMBOL_FEED_STALLED", symbol: "EURUSD" },
      { event: "SYMBOL_FEED_RECOVERED", symbol: "EURUSD" },
    ]);
    open = [];
    clock.advance(31000);
    await marketData.checkFeedDiagnostics();
    expect(events).toHaveLength(2);
    expect(marketData.status().feedDiagnostics).toEqual({});
    await marketData.stop();
  });
  it("continues bounded outer retries beyond ten minutes and requires genuine current-feed recovery", async () => {
    const clock = new MutableClock(),
      provider = new InitiallyFailingProvider();
    let available = false;
    provider.connect = async () => {
      provider.attempts++;
      if (!available) throw new Error("outage");
      await provider.delegate.connect();
    };
    const { marketData, scheduler } = createMarketData(provider, clock);
    await marketData.start(["EURUSD"]);
    for (let n = 0; n < 100; n++) {
      scheduler.runNext();
      clock.advance(8000);
      await flushLifecycle();
    }
    expect(provider.attempts).toBeGreaterThan(90);
    expect(marketData.isReady()).toBe(false);
    available = true;
    scheduler.runNext();
    await flushLifecycle();
    expect(() => marketData.requireTradableQuote("EURUSD")).toThrow();
    await emit(provider.delegate, clock, "EURUSD");
    expect(marketData.reconcile()).toBe(true);
    await marketData.stop();
    const attempts = provider.attempts;
    for (const task of scheduler.tasks) if (!task.cancelled) task.task();
    await flushLifecycle();
    expect(provider.attempts).toBe(attempts);
  });
  it("a duplicate last-price closure signal invalidates trading immediately", async () => {
    const clock = new MutableClock(),
      provider = new MockMarketDataProvider();
    const { marketData } = createMarketData(provider, clock);
    await marketData.start([]);
    marketData.reconcile();
    await emit(provider, clock, "EURUSD");
    expect(marketData.requireTradableQuote("EURUSD").bid).toBe("1.1");
    await provider.emitTick({
      symbol: "EURUSD",
      rawSymbol: "EURUSD",
      bid: "1.1",
      ask: "1.1001",
      providerTimestamp: clock.now().toISOString(),
      receivedTimestamp: clock.now().toISOString(),
      marketState: "CLOSED",
    });
    expect(() => marketData.requireTradableQuote("EURUSD")).toThrow(TradableQuoteUnavailableError);
    await marketData.stop();
  });
  it.each(["CLOSED", "SUSPENDED"] as const)(
    "refuses executable quotes explicitly marked %s by the provider",
    async (marketState) => {
      const clock = new MutableClock(),
        provider = new MockMarketDataProvider();
      const { marketData } = createMarketData(provider, clock);
      await marketData.start([]);
      marketData.reconcile();
      await provider.emitTick({
        symbol: "EURUSD",
        rawSymbol: "EURUSD",
        bid: "1.1",
        ask: "1.1001",
        providerTimestamp: clock.now().toISOString(),
        receivedTimestamp: clock.now().toISOString(),
        marketState,
      });
      await flushLifecycle();
      expect(() => marketData.requireTradableQuote("EURUSD")).toThrow(
        TradableQuoteUnavailableError,
      );
      await marketData.stop();
    },
  );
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
    expect(marketData.latestAcceptedQuote("NAS100")).toMatchObject({
      symbol: "NAS100",
      bid: "20000",
      ask: "20000.1",
    });
    expect(marketData.latestAcceptedQuote("UNKNOWN")).toBeUndefined();
    clock.advance(30_001);
    expect(() => marketData.requireTradableQuote("NAS100")).toThrowError(
      TradableQuoteUnavailableError,
    );
    expect(marketData.latestAcceptedQuote("NAS100")).toBeUndefined();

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

  it("keeps process authority independent of one symbol's freshness and reports each symbol", async () => {
    const clock = new MutableClock();
    const provider = new MockMarketDataProvider();
    const { marketData } = createMarketData(provider, clock);
    await marketData.start(["EURUSD", "XAUUSD"]);
    expect(provider.status().desiredSubscriptions).toHaveLength(30);
    // PV-BUG-002: a missing dependency no longer makes the shared process unready.
    expect(marketData.reconcile()).toBe(true);
    expect(marketData.symbolAvailability("EURUSD")).toBe("CURRENT_FEED_QUOTE_MISSING");

    await emit(provider, clock, "EURUSD");
    expect(marketData.symbolAvailability("EURUSD")).toBeNull();
    expect(marketData.symbolAvailability("XAUUSD")).toBe("CURRENT_FEED_QUOTE_MISSING");
    await emit(provider, clock, "XAUUSD", "2000", "2000.1");
    expect(marketData.symbolAvailability("XAUUSD")).toBeNull();
    expect(marketData.status().symbolStates).toMatchObject({
      EURUSD: "LIVE",
      XAUUSD: "LIVE",
      NAS100: "DISCONNECTED",
    });

    clock.advance(30_001);
    expect(marketData.isReady()).toBe(true);
    expect(marketData.symbolAvailability("EURUSD")).toBe("QUOTE_STALE");
    expect(() => marketData.requireTradableQuote("XAUUSD")).toThrow(TradableQuoteUnavailableError);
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
    expect(marketData.isReady()).toBe(false);
    provider.simulateReconnect();
    // The new feed restores process authority, but no prior-feed quote is executable.
    expect(marketData.reconcile()).toBe(true);
    expect(marketData.symbolAvailability("EURUSD")).toBe("CURRENT_FEED_QUOTE_MISSING");
    expect(marketData.latestAcceptedQuote("EURUSD")).toBeUndefined();
    await emit(provider, clock, "EURUSD", "1.12", "1.1201");
    expect(marketData.symbolAvailability("EURUSD")).toBeNull();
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
    expect(marketData.isReady()).toBe(true);
    expect(marketData.symbolAvailability("EURUSD")).toBe("QUOTE_STALE");
    expect(marketData.symbolAvailability("XAUUSD")).toBeNull();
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
    expect(marketData.isReady()).toBe(true);
    expect(marketData.symbolAvailability("EURUSD")).toBe("QUOTE_STALE");
    expect(marketData.symbolAvailability("XAUUSD")).toBeNull();
    expect(marketData.symbolAvailability("NAS100")).toBeNull();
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

  it("makes an abnormal-spread symbol unavailable but retains a normal-spread jump as diagnostic", async () => {
    const clock = new MutableClock();
    const provider = new MockMarketDataProvider();
    const { marketData } = createMarketData(provider, clock);
    await marketData.start(["EURUSD"]);
    await emit(provider, clock, "EURUSD", "1", "1.02");
    expect(marketData.status().symbolStates["EURUSD"]).toBe("DEGRADED");
    expect(marketData.reconcile()).toBe(true);
    expect(marketData.symbolAvailability("EURUSD")).toBe("UNSAFE_SPREAD");

    clock.advance(1);
    await emit(provider, clock, "EURUSD", "2", "2.0001");
    expect(marketData.status().symbolStates["EURUSD"]).toBe("DEGRADED");
    expect(marketData.symbolAvailability("EURUSD")).toBeNull();
  });

  it("fails readiness closed when authoritative accepted-tick processing rejects", async () => {
    const clock = new MutableClock();
    const provider = new MockMarketDataProvider();
    const { marketData } = createMarketData(provider, clock, undefined, () =>
      Promise.reject(new Error("authoritative processing failed")),
    );
    await marketData.start(["EURUSD"]);
    await expect(emit(provider, clock, "EURUSD")).rejects.toThrow(
      "authoritative processing failed",
    );

    expect(marketData.reconcile()).toBe(false);
    expect(marketData.status().statistics.processingFailures).toBe(1);
  });

  it("[ordering fix] processes same-symbol T1 fully before starting T2", async () => {
    const clock = new MutableClock();
    const provider = new MockMarketDataProvider();
    const events: string[] = [];
    let releaseFirst: (() => void) | undefined;
    const firstGate = new Promise<void>((resolve) => (releaseFirst = resolve));
    const { marketData } = createMarketData(provider, clock, undefined, async (accepted) => {
      const sequence = accepted.normalizedSequence.toString();
      events.push(`start:${sequence}`);
      if (sequence === "1") await firstGate;
      events.push(`finish:${sequence}`);
    });
    await marketData.start([]);

    const first = emitWithoutWaiting(provider, clock, "EURUSD");
    clock.advance(1);
    const second = emitWithoutWaiting(provider, clock, "EURUSD");
    await Promise.resolve();
    expect(events).toEqual(["start:1"]);

    releaseFirst?.();
    await Promise.all([first, second]);
    expect(events).toEqual(["start:1", "finish:1", "start:2", "finish:2"]);
  });

  it("[ordering fix] keeps T1 trigger, execution, risk and publication before different-symbol T2", async () => {
    const clock = new MutableClock();
    const provider = new MockMarketDataProvider();
    const events: string[] = [];
    let releaseExecution: (() => void) | undefined;
    const executionGate = new Promise<void>((resolve) => (releaseExecution = resolve));
    const { marketData } = createMarketData(provider, clock, undefined, async (accepted) => {
      events.push(`trigger:${accepted.symbol}`);
      events.push(`execution:${accepted.symbol}`);
      if (accepted.symbol === "EURUSD") await executionGate;
      events.push(`risk:${accepted.symbol}`);
      events.push(`publish:${accepted.symbol}`);
    });
    await marketData.start([]);

    const first = emitWithoutWaiting(provider, clock, "EURUSD");
    clock.advance(1);
    const second = emitWithoutWaiting(provider, clock, "GBPUSD", "1.25", "1.2501");
    await Promise.resolve();
    expect(events).toEqual(["trigger:EURUSD", "execution:EURUSD"]);

    releaseExecution?.();
    await Promise.all([first, second]);
    expect(events).toEqual([
      "trigger:EURUSD",
      "execution:EURUSD",
      "risk:EURUSD",
      "publish:EURUSD",
      "trigger:GBPUSD",
      "execution:GBPUSD",
      "risk:GBPUSD",
      "publish:GBPUSD",
    ]);
  });

  it("[ordering fix] makes T1 execution state visible to actual pipeline risk before T2 can run", async () => {
    const clock = new MutableClock();
    const provider = new MockMarketDataProvider();
    const events: string[] = [];
    let positionCreated = false;
    let releaseExecution: (() => void) | undefined;
    const executionGate = new Promise<void>((resolve) => (releaseExecution = resolve));
    const pipeline = new AcceptedTickPipeline({
      pendingTriggers: {
        onAcceptedTick: (accepted) => {
          events.push(`trigger:${accepted.symbol}`);
          return Promise.resolve();
        },
      },
      executionRecovery: {
        recoverAcceptedTick: async (symbol) => {
          events.push(`execution-start:${symbol}`);
          if (symbol === "EURUSD") await executionGate;
          positionCreated = true;
          events.push(`execution-finish:${symbol}`);
        },
      },
      liveRisk: {
        onAcceptedTick: (accepted) => {
          if (!positionCreated) throw new Error("risk overtook execution");
          events.push(`risk:${accepted.symbol}`);
          return Promise.resolve({ affectedAccounts: 0, evaluatedAccounts: 0, updates: [] });
        },
      },
      realtime: {
        publishAccountRisk: () => undefined,
        publishAccountStatus: () => undefined,
        publishRiskBreach: () => undefined,
        publishQuote: (accepted) => events.push(`publish:${accepted.symbol}`),
      },
    });
    const { marketData } = createMarketData(provider, clock, undefined, (accepted, capability) =>
      pipeline.onAcceptedTick(accepted, capability),
    );
    await marketData.start([]);

    const first = emitWithoutWaiting(provider, clock, "EURUSD");
    clock.advance(1);
    const second = emitWithoutWaiting(provider, clock, "GBPUSD", "1.25", "1.2501");
    await Promise.resolve();
    expect(events).toEqual(["trigger:EURUSD", "execution-start:EURUSD"]);

    releaseExecution?.();
    await Promise.all([first, second]);
    expect(events).toEqual([
      "trigger:EURUSD",
      "execution-start:EURUSD",
      "execution-finish:EURUSD",
      "risk:EURUSD",
      "publish:EURUSD",
      "trigger:GBPUSD",
      "execution-start:GBPUSD",
      "execution-finish:GBPUSD",
      "risk:GBPUSD",
      "publish:GBPUSD",
    ]);
  });

  it("[ordering fix] bounds sustained accepted-tick work to one dispatcher and the fixed queue limit", async () => {
    const clock = new MutableClock();
    const provider = new MockMarketDataProvider();
    let active = 0;
    let maximumActive = 0;
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { marketData } = createMarketData(
      provider,
      clock,
      undefined,
      async () => {
        active += 1;
        maximumActive = Math.max(maximumActive, active);
        await gate;
        active -= 1;
      },
      undefined,
      8,
    );
    await marketData.start([]);

    const burst = Array.from({ length: 8 }, () => {
      const emitted = emitWithoutWaiting(provider, clock, "EURUSD");
      clock.advance(1);
      return emitted;
    });
    await Promise.resolve();
    expect(marketData.status().statistics).toMatchObject({
      acceptedTickQueueDepth: 8,
      acceptedTickQueueLimit: 8,
      acceptedTickQueueHighWaterMark: 8,
      acceptedTickProcessingLimit: 1,
      acceptedTickQueueOverflows: 0,
    });

    release?.();
    await Promise.all(burst);
    expect(maximumActive).toBe(1);
    expect(marketData.status().statistics.acceptedTickQueueDepth).toBe(0);
  });

  it("[overflow recovery] fails closed, drains admitted work and reconnects automatically", async () => {
    const clock = new MutableClock();
    const provider = new MockMarketDataProvider();
    const processed: string[] = [];
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const created = createMarketData(
      provider,
      clock,
      undefined,
      async (accepted, capability) => {
        processed.push(`start:${accepted.normalizedSequence}`);
        if (accepted.normalizedSequence === 1n) await gate;
        expect(created.marketData.isReadyForAcceptedTick(capability)).toBe(true);
        processed.push(`finish:${accepted.normalizedSequence}`);
      },
      undefined,
      2,
    );
    const { marketData } = created;
    await marketData.start([]);

    const first = emitWithoutWaiting(provider, clock, "EURUSD");
    clock.advance(1);
    const second = emitWithoutWaiting(provider, clock, "EURUSD");
    clock.advance(1);
    const overflow = emitWithoutWaiting(provider, clock, "EURUSD");
    const settled = Promise.allSettled([first, second, overflow]);
    expect(marketData.status()).toMatchObject({
      accepting: false,
      processingHealthy: false,
      ready: false,
      statistics: { acceptedTickQueueDepth: 2, acceptedTickQueueOverflows: 1 },
    });
    expect(provider.status().connectionState).toBe("CONNECTED");
    expect(processed).toEqual(["start:1"]);

    release?.();
    const results = await settled;
    await flushLifecycle();

    expect(results.map((result) => result.status)).toEqual(["fulfilled", "fulfilled", "rejected"]);
    expect(processed).toEqual(["start:1", "finish:1", "start:2", "finish:2"]);
    expect(marketData.status()).toMatchObject({
      accepting: true,
      processingHealthy: true,
      statistics: {
        ticksAccepted: 2,
        acceptedTickQueueOverflows: 1,
        acceptedTickQueueHighWaterMark: 2,
      },
    });
    expect(provider.status()).toMatchObject({
      connectionState: "CONNECTED",
      feedInstanceId: "mock-2",
      statistics: { disconnects: 1 },
    });
  });

  it("[overflow recovery] bounds admission at 1024 including active and rejects candidate 1025 before QuoteStore", async () => {
    const clock = new MutableClock();
    const provider = new MockMarketDataProvider();
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { marketData, quoteStore } = createMarketData(provider, clock, undefined, () => gate);
    await marketData.start([]);

    const admitted: Promise<void>[] = [];
    for (let index = 0; index < 1_024; index += 1) {
      admitted.push(emitWithoutWaiting(provider, clock, "EURUSD"));
      clock.advance(1);
    }
    await Promise.resolve();
    expect(marketData.status().statistics).toMatchObject({
      acceptedTickQueueDepth: 1_024,
      acceptedTickQueueLimit: 1_024,
      acceptedTickQueueHighWaterMark: 1_024,
    });

    const overflow = emitWithoutWaiting(provider, clock, "EURUSD", "9", "9.1");
    await expect(overflow).rejects.toThrow("capacity 1024 was exhausted");
    expect(quoteStore.get("EURUSD")?.bid).toBe("1.1");
    expect(marketData.status()).toMatchObject({
      accepting: false,
      processingHealthy: false,
      statistics: { acceptedTickQueueOverflows: 1 },
    });

    release?.();
    await Promise.all(admitted);
    await flushLifecycle();
    expect(marketData.status()).toMatchObject({
      accepting: true,
      processingHealthy: true,
      statistics: { ticksAccepted: 1_024, acceptedTickQueueDepth: 0 },
    });
    expect(quoteStore.get("EURUSD")?.bid).toBe("1.1");
    expect(provider.status().feedInstanceId).toBe("mock-2");
  });

  it("[overflow recovery] requires fresh post-recovery data before old quotes are executable", async () => {
    const clock = new MutableClock();
    const provider = new MockMarketDataProvider();
    let block = false;
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const created = createMarketData(
      provider,
      clock,
      undefined,
      async (_accepted, capability) => {
        if (block) await gate;
        expect(created.marketData.isReadyForAcceptedTick(capability)).toBe(true);
      },
      undefined,
      2,
    );
    const { marketData, quoteStore } = created;
    await marketData.start(["EURUSD"]);
    await emit(provider, clock, "EURUSD");
    expect(marketData.reconcile()).toBe(true);
    expect(quoteStore.get("EURUSD")?.feedInstanceId).toBe("mock-1");

    block = true;
    clock.advance(1);
    const first = emitWithoutWaiting(provider, clock, "EURUSD", "1.11", "1.1101");
    clock.advance(1);
    const second = emitWithoutWaiting(provider, clock, "EURUSD", "1.12", "1.1201");
    clock.advance(1);
    await expect(emitWithoutWaiting(provider, clock, "EURUSD", "1.13", "1.1301")).rejects.toThrow(
      "capacity 2 was exhausted",
    );
    expect(quoteStore.get("EURUSD")?.bid).toBe("1.11");

    block = false;
    release?.();
    await Promise.all([first, second]);
    await flushLifecycle();
    expect(provider.status().feedInstanceId).toBe("mock-2");
    expect(quoteStore.get("EURUSD")).toMatchObject({ bid: "1.12", feedInstanceId: "mock-1" });
    expect(marketData.status()).toMatchObject({
      accepting: true,
      processingHealthy: true,
      ready: false,
    });
    // Process authority is re-established on the new feed; the old feed's quote is not.
    expect(marketData.reconcile()).toBe(true);
    expect(marketData.latestAcceptedQuote("EURUSD")).toBeUndefined();
    expect(marketData.symbolAvailability("EURUSD")).toBe("CURRENT_FEED_QUOTE_MISSING");

    clock.advance(1);
    await emit(provider, clock, "EURUSD", "1.14", "1.1401");
    expect(quoteStore.get("EURUSD")?.feedInstanceId).toBe("mock-2");
    expect(marketData.symbolAvailability("EURUSD")).toBeNull();
  });

  it("[overflow recovery] refuses new authoritative admission while the admitted backlog drains", async () => {
    const clock = new MutableClock();
    const provider = new MockMarketDataProvider();
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { marketData, quoteStore } = createMarketData(
      provider,
      clock,
      undefined,
      () => gate,
      undefined,
      1,
    );
    await marketData.start([]);

    const admitted = emitWithoutWaiting(provider, clock, "EURUSD", "1.1", "1.1001");
    clock.advance(1);
    await expect(emitWithoutWaiting(provider, clock, "EURUSD", "2", "2.0001")).rejects.toThrow(
      "capacity 1 was exhausted",
    );
    clock.advance(1);
    await expect(
      emitWithoutWaiting(provider, clock, "EURUSD", "3", "3.0001"),
    ).resolves.toBeUndefined();
    expect(quoteStore.get("EURUSD")?.bid).toBe("1.1");
    expect(marketData.status().statistics.acceptedTickQueueDepth).toBe(1);

    release?.();
    await admitted;
    await flushLifecycle();
    expect(marketData.status().statistics.ticksAccepted).toBe(1);
  });

  it("[overflow recovery] processes new ticks and recovers again after a second overflow", async () => {
    const clock = new MutableClock();
    const provider = new MockMarketDataProvider();
    let activeGate: Promise<void> | undefined;
    let processed = 0;
    const { marketData } = createMarketData(
      provider,
      clock,
      undefined,
      async () => {
        const gate = activeGate;
        if (gate !== undefined) await gate;
        processed += 1;
      },
      undefined,
      1,
    );
    await marketData.start([]);

    const overflowCycle = async (bid: string) => {
      let release: (() => void) | undefined;
      activeGate = new Promise<void>((resolve) => (release = resolve));
      const admitted = emitWithoutWaiting(provider, clock, "EURUSD", bid, `${bid}1`);
      clock.advance(1);
      await expect(emitWithoutWaiting(provider, clock, "EURUSD", "9", "9.1")).rejects.toThrow(
        "capacity 1 was exhausted",
      );
      activeGate = undefined;
      release?.();
      await admitted;
      await flushLifecycle();
    };

    await overflowCycle("1.1");
    expect(provider.status().feedInstanceId).toBe("mock-2");
    clock.advance(1);
    await emit(provider, clock, "EURUSD", "1.2", "1.21");
    expect(processed).toBe(2);

    clock.advance(1);
    await overflowCycle("1.3");
    expect(provider.status().feedInstanceId).toBe("mock-3");
    expect(marketData.status()).toMatchObject({
      accepting: true,
      processingHealthy: true,
      statistics: { acceptedTickQueueOverflows: 2 },
    });
    clock.advance(1);
    await emit(provider, clock, "EURUSD", "1.4", "1.41");
    expect(processed).toBe(4);
  });

  it("[overflow recovery] remains fail closed across bounded reconnect failures before retry succeeds", async () => {
    const clock = new MutableClock();
    const provider = new RecoveryFailingProvider(2);
    const scheduler = new FakeScheduler();
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { marketData } = createMarketData(provider, clock, scheduler, () => gate, undefined, 1);
    await marketData.start(["EURUSD"]);

    const admitted = emitWithoutWaiting(provider, clock, "EURUSD");
    clock.advance(1);
    await expect(emitWithoutWaiting(provider, clock, "EURUSD")).rejects.toThrow(
      "capacity 1 was exhausted",
    );
    release?.();
    await admitted;
    await flushLifecycle();

    expect(provider.connectAttempts).toBe(2);
    expect(marketData.status()).toMatchObject({
      accepting: false,
      processingHealthy: false,
      ready: false,
    });
    expect(scheduler.tasks.find((task) => !task.cancelled)?.delay).toBe(1_000);

    scheduler.runNext();
    await flushLifecycle();
    expect(provider.connectAttempts).toBe(3);
    expect(marketData.status()).toMatchObject({ accepting: false, processingHealthy: false });
    expect(scheduler.tasks.find((task) => !task.cancelled)?.delay).toBe(2_000);

    scheduler.runNext();
    await flushLifecycle();
    expect(provider.connectAttempts).toBe(4);
    expect(marketData.status()).toMatchObject({
      accepting: true,
      processingHealthy: true,
      ready: false,
    });
    expect(provider.status().feedInstanceId).toBe("mock-2");
  });

  it("[overflow recovery] cancels recovery cleanly when shutdown begins during reconnect", async () => {
    const clock = new MutableClock();
    const provider = new CancellableRecoveryProvider();
    const scheduler = new FakeScheduler();
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { marketData } = createMarketData(provider, clock, scheduler, () => gate, undefined, 1);
    await marketData.start([]);

    const admitted = emitWithoutWaiting(provider, clock, "EURUSD");
    clock.advance(1);
    await expect(emitWithoutWaiting(provider, clock, "EURUSD")).rejects.toThrow(
      "capacity 1 was exhausted",
    );
    release?.();
    await admitted;
    await flushLifecycle();
    expect(provider.connectAttempts).toBe(2);

    await marketData.stop();
    await flushLifecycle();
    expect(provider.connectAttempts).toBe(2);
    expect(provider.status().connectionState).toBe("DISCONNECTED");
    expect(marketData.status()).toMatchObject({ accepting: false, ready: false });
    expect(scheduler.tasks.filter((task) => !task.cancelled)).toEqual([]);
  });

  it("[overflow recovery] preserves first-readiness accepted-tick capability after recovery", async () => {
    const clock = new MutableClock();
    const provider = new MockMarketDataProvider();
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let block = true;
    const capabilities: boolean[] = [];
    const created = createMarketData(
      provider,
      clock,
      undefined,
      async (_accepted, capability) => {
        if (block) await gate;
        capabilities.push(created.marketData.isReadyForAcceptedTick(capability));
      },
      undefined,
      1,
    );
    const { marketData } = created;
    await marketData.start(["EURUSD"]);

    const admitted = emitWithoutWaiting(provider, clock, "EURUSD");
    clock.advance(1);
    await expect(emitWithoutWaiting(provider, clock, "EURUSD")).rejects.toThrow(
      "capacity 1 was exhausted",
    );
    block = false;
    release?.();
    await admitted;
    await flushLifecycle();
    expect(marketData.reconcile()).toBe(true);
    expect(marketData.symbolAvailability("EURUSD")).toBe("CURRENT_FEED_QUOTE_MISSING");

    clock.advance(1);
    await emit(provider, clock, "EURUSD", "1.2", "1.2001");
    expect(capabilities).toEqual([true, true]);
    expect(marketData.symbolAvailability("EURUSD")).toBeNull();
  });

  it("[ordering fix] drains already queued ordered work before provider shutdown", async () => {
    const clock = new MutableClock();
    const provider = new MockMarketDataProvider();
    const processed: string[] = [];
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { marketData } = createMarketData(provider, clock, undefined, async (accepted) => {
      processed.push(`start:${accepted.normalizedSequence}`);
      if (accepted.normalizedSequence === 1n) await gate;
      processed.push(`finish:${accepted.normalizedSequence}`);
    });
    await marketData.start([]);

    const first = emitWithoutWaiting(provider, clock, "EURUSD");
    clock.advance(1);
    const second = emitWithoutWaiting(provider, clock, "EURUSD");
    const stopping = marketData.stop();
    await Promise.resolve();
    expect(processed).toEqual(["start:1"]);

    release?.();
    await Promise.all([first, second, stopping]);
    expect(processed).toEqual(["start:1", "finish:1", "start:2", "finish:2"]);
    expect(provider.status().connectionState).toBe("DISCONNECTED");
    expect(marketData.status().statistics.acceptedTickQueueDepth).toBe(0);
  });

  it("[ordering fix] grants the first readiness-establishing tick a valid accepted-tick capability", async () => {
    const clock = new MutableClock();
    const provider = new MockMarketDataProvider();
    let capabilityWasReady = false;
    const created = createMarketData(provider, clock, undefined, (_accepted, capability) => {
      capabilityWasReady = created.marketData.isReadyForAcceptedTick(capability);
    });
    const { marketData } = created;
    await marketData.start(["EURUSD"]);
    expect(marketData.reconcile()).toBe(true);
    expect(marketData.symbolAvailability("EURUSD")).toBe("CURRENT_FEED_QUOTE_MISSING");

    await emit(provider, clock, "EURUSD");

    expect(capabilityWasReady).toBe(true);
    expect(marketData.symbolAvailability("EURUSD")).toBeNull();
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
    const emitted = provider.emitTick({
      symbol: "EURUSD",
      rawSymbol: "EURUSD",
      bid: "1.1",
      ask: "1.2",
      providerTimestamp: clock.now().toISOString(),
      receivedTimestamp: clock.now().toISOString(),
    });
    await Promise.resolve();
    const stopping = marketData.stop();
    let stopped = false;
    void stopping.then(() => (stopped = true));
    await Promise.resolve();
    expect(stopped).toBe(false);
    expect(accepted).toBe(1);
    release?.();
    await Promise.all([emitted, stopping]);
    expect(marketData.status().provider.connectionState).toBe("DISCONNECTED");
  });
});

describe("PF-03 acceptsRequiredSymbol", () => {
  it("is exactly the requirement predicate of updateRequiredSymbols, with no side effect", () => {
    const registry = createLaunchSymbolRegistry();
    const marketData = new EngineMarketData({
      provider: new MockMarketDataProvider(),
      registry,
      quoteStore: new QuoteStore({
        canonicalSymbols: ["EURUSD", "USDJPY"],
        staleAfterMillisecondsBySymbol: { EURUSD: 30000, USDJPY: 30000 },
        futureToleranceMilliseconds: 5000,
        maximumSpreadBasisPoints: "100",
        maximumJumpBasisPoints: "1000",
      }),
      clock: new MutableClock(),
      configuredCanonicalSymbols: ["EURUSD", "USDJPY"],
      initialRetryMilliseconds: 1000,
      maximumRetryMilliseconds: 8000,
      scheduler: new FakeScheduler(),
    });
    // Registered and enabled, but not configured for this Engine.
    expect(registry.getByCanonical("US30")?.enabled).toBe(true);
    for (const symbol of ["EURUSD", "USDJPY", "US30", "NOT_A_SYMBOL"]) {
      const accepted = marketData.acceptsRequiredSymbol(symbol);
      let threw = false;
      try {
        marketData.updateRequiredSymbols([symbol]);
      } catch {
        threw = true;
      }
      expect({ symbol, accepted }).toEqual({ symbol, accepted: !threw });
    }
    expect(marketData.acceptsRequiredSymbol("EURUSD")).toBe(true);
    expect(marketData.acceptsRequiredSymbol("US30")).toBe(false);
    expect(marketData.acceptsRequiredSymbol("NOT_A_SYMBOL")).toBe(false);
  });
});
