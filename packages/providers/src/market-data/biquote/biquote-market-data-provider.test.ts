import type { Clock } from "@propfirm/shared/time";
import { describe, expect, it } from "vitest";
import { createLaunchSymbolRegistry } from "../symbol-registry.js";
import { BiQuoteMarketDataProvider } from "./biquote-market-data-provider.js";
import { BiQuoteMappingError, mapBiQuoteTick } from "./biquote-mapper.js";
import { createBiQuoteSymbolMap } from "./biquote-symbol-map.js";
import type { BiQuoteHubConnection } from "./signalr-connection.js";

class FixedClock implements Clock {
  now(): Date {
    return new Date("2026-09-03T12:00:00.123Z");
  }
}

class FakeConnection implements BiQuoteHubConnection {
  startCount = 0;
  stopCount = 0;
  readonly invocations: Array<{ method: string; arguments: readonly unknown[] }> = [];
  readonly subscriptions = new Set<string>();
  readonly tickHandlers: Array<(payload: unknown) => void> = [];
  reconnectingHandler: (() => void) | undefined;
  reconnectedHandler: (() => void) | undefined;
  closeHandler: (() => void) | undefined;

  start(): Promise<void> {
    this.startCount += 1;
    return Promise.resolve();
  }

  stop(): Promise<void> {
    this.stopCount += 1;
    this.closeHandler?.();
    return Promise.resolve();
  }

  invoke<Result = unknown>(methodName: string, ...args: readonly unknown[]): Promise<Result> {
    this.invocations.push({ method: methodName, arguments: args });
    const symbols = args[0];
    if (methodName === "Subscribe" && Array.isArray(symbols)) {
      for (const symbol of symbols) if (typeof symbol === "string") this.subscriptions.add(symbol);
    }
    if (methodName === "Unsubscribe" && Array.isArray(symbols)) {
      for (const symbol of symbols)
        if (typeof symbol === "string") this.subscriptions.delete(symbol);
    }
    const result = methodName === "GetSubscriptions" ? [...this.subscriptions] : undefined;
    return Promise.resolve(result as Result);
  }

  on(methodName: string, handler: (payload: unknown) => void): void {
    if (methodName === "ReceiveTick") this.tickHandlers.push(handler);
  }

  onreconnecting(handler: () => void): void {
    this.reconnectingHandler = handler;
  }

  onreconnected(handler: () => void): void {
    this.reconnectedHandler = handler;
  }

  onclose(handler: () => void): void {
    this.closeHandler = handler;
  }

  emit(payload: unknown): void {
    for (const handler of this.tickHandlers) handler(payload);
  }
}

class DeferredStartConnection extends FakeConnection {
  #resolveStart: (() => void) | undefined;
  readonly startGate = new Promise<void>((resolve) => {
    this.#resolveStart = resolve;
  });

  override start(): Promise<void> {
    this.startCount += 1;
    return this.startGate;
  }

  resolveStart(): void {
    this.#resolveStart?.();
  }
}

function createProvider(connection = new FakeConnection()) {
  let feed = 0;
  return {
    connection,
    provider: new BiQuoteMarketDataProvider({
      hubUrl: "https://biquote.io/hubs/tick",
      registry: createLaunchSymbolRegistry(),
      clock: new FixedClock(),
      connectionFactory: () => connection,
      feedInstanceIdFactory: () => `feed-${++feed}`,
    }),
  };
}

describe("BiQuote market-data adapter", () => {
  it("connects idempotently, registers ReceiveTick once and manages desired subscriptions", async () => {
    const { connection, provider } = createProvider();
    expect(connection.tickHandlers).toHaveLength(1);
    await provider.subscribe(["EURUSD", "EURUSD", "NAS100", "GER40", "FRA40"]);
    await provider.connect();
    await provider.connect();
    await provider.subscribe(["EURUSD"]);

    expect(connection.startCount).toBe(1);
    expect(connection.invocations.filter(({ method }) => method === "Subscribe")).toHaveLength(1);
    expect(connection.invocations.some(({ method }) => method === "GetSubscriptions")).toBe(true);
    expect(provider.status()).toMatchObject({
      connectionState: "CONNECTED",
      feedInstanceId: "feed-1",
      desiredSubscriptions: ["EURUSD", "FRA40", "GER40", "NAS100"],
      activeSubscriptions: ["EURUSD", "FRA40", "GER40", "NAS100"],
    });
    expect(connection.invocations.find(({ method }) => method === "Subscribe")).toEqual({
      method: "Subscribe",
      arguments: [["EURUSD", "FR40", "DE30", "USTEC"]],
    });

    await provider.unsubscribe(["NAS100", "GER40", "FRA40"]);
    expect(connection.invocations.at(-1)).toEqual({
      method: "Unsubscribe",
      arguments: [["USTEC", "DE30", "FR40"]],
    });
    expect(provider.status().desiredSubscriptions).toEqual(["EURUSD"]);
  });

  it("maps provider aliases, preserves decimal strings and keeps provider fields out", async () => {
    const { connection, provider } = createProvider();
    const ticks: unknown[] = [];
    provider.onTick((tick) => {
      ticks.push(tick);
    });
    await provider.subscribe(["NAS100"]);
    await provider.connect();
    connection.emit({
      symbol: "USTEC",
      bid: 20123.1,
      ask: 20123.25,
      timestamp: "2026-09-03T11:59:59.000Z",
      source: "provider-native",
      volume: 123,
    });

    expect(ticks).toEqual([
      {
        symbol: "NAS100",
        bid: "20123.1",
        ask: "20123.25",
        providerTimestamp: "2026-09-03T11:59:59.000Z",
        receivedTimestamp: "2026-09-03T12:00:00.123Z",
        providerId: "biquote",
        feedInstanceId: "feed-1",
        rawSymbol: "USTEC",
      },
    ]);
    expect(ticks[0]).not.toHaveProperty("source");
    expect(ticks[0]).not.toHaveProperty("volume");
  });

  it("rejects malformed and unknown payloads without delivery", async () => {
    const { connection, provider } = createProvider();
    const ticks: unknown[] = [];
    provider.onTick((tick) => {
      ticks.push(tick);
    });
    await provider.subscribe(["EURUSD"]);
    await provider.connect();
    connection.emit({ symbol: "EURUSD", bid: "NaN", ask: 1.2, timestamp: "bad" });
    connection.emit({
      symbol: "BTCUSD",
      bid: 1,
      ask: 2,
      timestamp: "2026-09-03T12:00:00.000Z",
    });

    expect(ticks).toEqual([]);
    expect(provider.status().statistics).toMatchObject({
      ticksReceived: 2,
      ticksNormalized: 0,
      ticksRejected: 2,
      unknownSymbols: 1,
    });
  });

  it("coalesces automatic reconnect restoration and the Engine outer retry", async () => {
    const { provider, connection } = createProvider();
    await provider.subscribe(["EURUSD", "NAS100"]);
    await provider.connect();
    connection.subscriptions.clear();
    connection.reconnectingHandler?.();
    connection.reconnectedHandler?.();
    await Promise.all([provider.connect(), provider.connect()]);
    expect(connection.invocations.filter((call) => call.method === "Subscribe")).toHaveLength(2);
    expect(connection.tickHandlers).toHaveLength(1);
    expect(provider.status().activeSubscriptions).toEqual(["EURUSD", "NAS100"]);
    await provider.disconnect();
  });
  it("restarts an exhausted transport with the exact desired set and a new quote identity", async () => {
    const { provider, connection } = createProvider();
    await provider.subscribe(["EURUSD", "NAS100"]);
    await provider.connect();
    const first = provider.status().feedInstanceId;
    connection.closeHandler?.();
    connection.subscriptions.clear();
    await provider.unsubscribe(["NAS100"]);
    await provider.subscribe(["USDJPY"]);
    await Promise.all([provider.connect(), provider.connect()]);
    expect(connection.startCount).toBe(2);
    expect(provider.status().activeSubscriptions).toEqual(["EURUSD", "USDJPY"]);
    expect(provider.status().feedInstanceId).not.toBe(first);
    expect(connection.tickHandlers).toHaveLength(1);
    await provider.disconnect();
  });
  it("removes a revoked subscription changed during recovery before reporting connected", async () => {
    const { provider, connection } = createProvider();
    await provider.subscribe(["EURUSD", "NAS100"]);
    await provider.connect();
    connection.subscriptions.clear();
    connection.reconnectingHandler?.();
    connection.reconnectedHandler?.();
    await provider.unsubscribe(["NAS100"]);
    await provider.subscribe(["USDJPY"]);
    await provider.connect();
    expect([...connection.subscriptions].sort()).toEqual(["EURUSD", "USDJPY"]);
    expect(provider.status().activeSubscriptions).toEqual(["EURUSD", "USDJPY"]);
    await provider.disconnect();
  });
  it("re-subscribes after reconnect without duplicate listeners and disconnects cleanly", async () => {
    const { connection, provider } = createProvider();
    await provider.subscribe(["EURUSD", "NAS100"]);
    await provider.connect();
    connection.subscriptions.clear();
    connection.reconnectingHandler?.();
    expect(provider.status().connectionState).toBe("RECOVERING");
    connection.reconnectedHandler?.();
    await new Promise<void>((resolve) => queueMicrotask(resolve));

    expect(connection.tickHandlers).toHaveLength(1);
    expect(provider.status()).toMatchObject({
      connectionState: "CONNECTED",
      feedInstanceId: "feed-2",
      activeSubscriptions: ["EURUSD", "NAS100"],
    });
    expect(provider.status().statistics.reconnects).toBe(1);

    await provider.disconnect();
    expect(connection.stopCount).toBe(1);
    expect(provider.status().connectionState).toBe("DISCONNECTED");
    const invocationCount = connection.invocations.length;
    connection.reconnectingHandler?.();
    connection.reconnectedHandler?.();
    await new Promise<void>((resolve) => queueMicrotask(resolve));
    expect(connection.invocations).toHaveLength(invocationCount);
  });

  it("invalidates an in-flight start if the transport closes before its completion callback", async () => {
    const connection = new DeferredStartConnection();
    const { provider } = createProvider(connection);
    await provider.subscribe(["EURUSD"]);
    const connecting = provider.connect();
    connection.closeHandler?.();
    connection.resolveStart();
    await connecting;
    expect(provider.status().connectionState).toBe("DISCONNECTED");
    expect(provider.status().activeSubscriptions).toEqual([]);
    await provider.connect();
    expect(connection.startCount).toBe(2);
    expect(provider.status().activeSubscriptions).toEqual(["EURUSD"]);
    await provider.disconnect();
  });
  it("stops the transport before draining a retry blocked on subscription confirmation", async () => {
    class HungConfirmationConnection extends FakeConnection {
      block = false;
      rejectConfirmation: ((error: Error) => void) | undefined;
      override invoke<Result = unknown>(
        method: string,
        ...args: readonly unknown[]
      ): Promise<Result> {
        if (this.block && method === "GetSubscriptions")
          return new Promise((_resolve, reject) => {
            this.rejectConfirmation = reject;
          });
        return super.invoke<Result>(method, ...args);
      }
      override stop(): Promise<void> {
        this.rejectConfirmation?.(new Error("transport stopped"));
        return super.stop();
      }
    }
    const connection = new HungConfirmationConnection(),
      { provider } = createProvider(connection);
    await provider.subscribe(["EURUSD"]);
    await provider.connect();
    connection.block = true;
    connection.reconnectingHandler?.();
    connection.reconnectedHandler?.();
    const retry = provider.connect();
    for (let n = 0; n < 4; n++) await Promise.resolve();
    const stopping = provider.disconnect();
    try {
      expect(connection.stopCount).toBe(1);
    } finally {
      connection.rejectConfirmation?.(new Error("fixture cleanup"));
      await Promise.allSettled([retry, stopping]);
    }
    expect(provider.status().connectionState).toBe("DISCONNECTED");
  });
  it("waits for and neutralizes an initial start that completes after disconnect", async () => {
    const connection = new DeferredStartConnection();
    const { provider } = createProvider(connection);
    const states: string[] = [];
    provider.onStateChange(({ connectionState }) => states.push(connectionState));
    await provider.subscribe(["EURUSD"]);
    const connecting = provider.connect();
    const disconnecting = provider.disconnect();
    let disconnected = false;
    void disconnecting.then(() => {
      disconnected = true;
    });
    await Promise.resolve();

    expect(disconnected).toBe(false);
    connection.resolveStart();
    await Promise.all([connecting, disconnecting]);

    expect(connection.stopCount).toBe(1);
    expect(connection.invocations.some(({ method }) => method === "Subscribe")).toBe(false);
    expect(provider.status()).toMatchObject({
      connectionState: "DISCONNECTED",
      activeSubscriptions: [],
    });
    expect(states).not.toContain("CONNECTED");
    const invocationCount = connection.invocations.length;
    connection.reconnectingHandler?.();
    connection.reconnectedHandler?.();
    await new Promise<void>((resolve) => queueMicrotask(resolve));
    expect(connection.invocations).toHaveLength(invocationCount);
    expect(provider.status().connectionState).toBe("DISCONNECTED");
  });

  it("observes an asynchronous tick-handler rejection without destabilizing lifecycle", async () => {
    const { connection, provider } = createProvider();
    provider.onTick(() => Promise.reject(new Error("authoritative processing failed")));
    await provider.subscribe(["EURUSD"]);
    await provider.connect();
    connection.emit({
      symbol: "EURUSD",
      bid: 1.1,
      ask: 1.1001,
      timestamp: "2026-09-03T11:59:59.000Z",
    });
    await new Promise<void>((resolve) => queueMicrotask(resolve));

    expect(provider.status()).toMatchObject({
      connectionState: "CONNECTED",
      statistics: { ticksNormalized: 1, ticksRejected: 1 },
    });
    await provider.disconnect();
    expect(provider.status().connectionState).toBe("DISCONNECTED");
  });

  it("rejects provider-native aliases at the canonical subscription boundary", async () => {
    const { connection, provider } = createProvider();

    await expect(provider.subscribe(["USTEC"])).rejects.toMatchObject({
      code: "UNKNOWN_CANONICAL_SYMBOL",
    });
    expect(provider.status().desiredSubscriptions).toEqual([]);
    expect(connection.invocations).toEqual([]);
  });
});

describe("BiQuote mapper", () => {
  it.each(["open", "closed", "suspended"] as const)(
    "preserves provider market state %s",
    (state) => {
      const registry = createLaunchSymbolRegistry();
      expect(
        mapBiQuoteTick(
          {
            symbol: "EURUSD",
            bid: 1.1,
            ask: 1.1001,
            timestamp: "2026-09-03T12:00:00Z",
            marketState: state,
          },
          registry,
          createBiQuoteSymbolMap(registry),
          new FixedClock(),
          "feed-state",
        ),
      ).toMatchObject({ marketState: state.toUpperCase() });
    },
  );
  it("requires an ISO provider timestamp and positive finite numeric syntax at the boundary", () => {
    const registry = createLaunchSymbolRegistry();
    expect(() =>
      mapBiQuoteTick(
        { symbol: "EURUSD", bid: Number.NaN, ask: 1.2, timestamp: "not-a-date" },
        registry,
        createBiQuoteSymbolMap(registry),
        new FixedClock(),
        "feed-1",
      ),
    ).toThrow(BiQuoteMappingError);
  });
});
