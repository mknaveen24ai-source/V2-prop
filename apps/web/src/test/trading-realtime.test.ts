import type {
  CanonicalTradingSymbol,
  TraderRealtimeServerFrame,
} from "@propfirm/contracts/trading";
import { ApiClientError } from "../lib/api-client";
import {
  REALTIME_RECONNECT_DELAYS_MS,
  TradingRealtimeClient,
  TradingRealtimeStore,
  getPublicRealtimeUrl,
  parseTraderRealtimeFrame,
} from "../lib/trading-realtime";
import { afterEach, describe, expect, it, vi } from "vitest";

const accountSnapshot = Object.freeze({
  publicAccountId: "PF-TRADING-ACCOUNT-1042",
  status: "ACTIVE",
  balance: "100000.00000000",
  riskAvailability: "AVAILABLE",
  riskAsOf: "2026-09-18T08:00:00.000Z",
  equity: "100010.00000000",
  floatingPnl: "10.00000000",
  usedMargin: "120.00000000",
  freeMargin: "99890.00000000",
});

const quote = Object.freeze({
  symbol: "EURUSD",
  bid: "1.12345678",
  ask: "1.12355678",
  providerTimestamp: "2026-09-18T08:00:00.000Z",
  engineTimestamp: "2026-09-18T08:00:00.010Z",
  sequence: "42",
});

class FakeSocket {
  readyState = 0;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  readonly sent: string[] = [];
  closeCalls = 0;

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.closeCalls += 1;
    this.readyState = 3;
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.(new Event("open"));
  }

  message(frame: TraderRealtimeServerFrame): void {
    this.onmessage?.(new MessageEvent("message", { data: JSON.stringify(frame) }));
  }

  serverClose(code = 1006): void {
    this.readyState = 3;
    this.onclose?.(new CloseEvent("close", { code }));
  }
}

async function flushPromises(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

function sentFrame(socket: FakeSocket, index: number): Record<string, unknown> {
  const raw = socket.sent[index];
  if (raw === undefined) throw new Error("Expected a sent realtime frame");
  const value: unknown = JSON.parse(raw);
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Expected a realtime frame object");
  }
  return value as Record<string, unknown>;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("realtime runtime parser", () => {
  it.each([
    [{ v: 1, type: "AUTH_OK", accounts: [accountSnapshot.publicAccountId] }, "AUTH_OK"],
    [{ v: 1, type: "SNAPSHOT", accounts: [accountSnapshot], quotes: [quote] }, "SNAPSHOT"],
    [{ v: 1, type: "QUOTE", quote }, "QUOTE"],
    [{ v: 1, type: "ACCOUNT_RISK", account: accountSnapshot }, "ACCOUNT_RISK"],
    [
      {
        v: 1,
        type: "ACCOUNT_STATUS",
        publicAccountId: accountSnapshot.publicAccountId,
        status: "LOCKED",
      },
      "ACCOUNT_STATUS",
    ],
    [
      {
        v: 1,
        type: "RISK_BREACH",
        publicAccountId: accountSnapshot.publicAccountId,
        status: "BREACH_PROCESSING",
        riskBreachId: "risk-breach-1",
        triggeredRuleIds: ["RULE-1"],
        detectedAt: "2026-09-18T08:02:00.000Z",
      },
      "RISK_BREACH",
    ],
    [{ v: 1, type: "ERROR", code: "UNKNOWN_SYMBOL", message: "Unknown symbol" }, "ERROR"],
  ] as const)("parses %s safely", (frame, type) => {
    expect(parseTraderRealtimeFrame(JSON.stringify(frame))).toMatchObject({ type });
  });

  it("ignores malformed frames and provider aliases", () => {
    expect(parseTraderRealtimeFrame("not-json")).toBeNull();
    expect(
      parseTraderRealtimeFrame(
        JSON.stringify({ v: 1, type: "QUOTE", quote: { ...quote, symbol: "EURUSD.PRO" } }),
      ),
    ).toBeNull();
    expect(
      parseTraderRealtimeFrame(JSON.stringify({ v: 2, type: "AUTH_OK", accounts: [] })),
    ).toBeNull();
  });

  it("derives same-origin WS/WSS and rejects mixed content even with an explicit URL", () => {
    expect(getPublicRealtimeUrl("", { protocol: "https:", host: "trader.example.test" })).toBe(
      "wss://trader.example.test/realtime",
    );
    expect(getPublicRealtimeUrl("", { protocol: "http:", host: "localhost:3000" })).toBe(
      "ws://localhost:3000/realtime",
    );
    expect(() =>
      getPublicRealtimeUrl("ws://localhost:4100/realtime", {
        protocol: "https:",
        host: "trader.example.test",
      }),
    ).toThrow(/WSS/);
  });

  it("accepts only credential-free ws/wss realtime URLs", () => {
    expect(getPublicRealtimeUrl("ws://localhost:4100/realtime")).toBe(
      "ws://localhost:4100/realtime",
    );
    expect(getPublicRealtimeUrl("wss://realtime.example.test/realtime")).toBe(
      "wss://realtime.example.test/realtime",
    );
    expect(() => getPublicRealtimeUrl("https://example.test/realtime")).toThrow(
      /NEXT_PUBLIC_REALTIME_URL/,
    );
    expect(() => getPublicRealtimeUrl("wss://example.test/realtime?ticket=secret")).toThrow(
      /NEXT_PUBLIC_REALTIME_URL/,
    );
  });
});

describe("realtime external store", () => {
  it("notifies only the quote symbol that changed", () => {
    const store = new TradingRealtimeStore();
    const eurListener = vi.fn();
    const gbpListener = vi.fn();
    store.subscribeQuote("EURUSD", eurListener);
    store.subscribeQuote("GBPUSD", gbpListener);

    store.apply({ v: 1, type: "QUOTE", quote });

    expect(store.getQuote("EURUSD")).toEqual(quote);
    expect(eurListener).toHaveBeenCalledOnce();
    expect(gbpListener).not.toHaveBeenCalled();
  });

  it("applies account status, risk breach, and error state without financial coercion", () => {
    const store = new TradingRealtimeStore();
    store.apply({ v: 1, type: "ACCOUNT_RISK", account: accountSnapshot });
    store.apply({
      v: 1,
      type: "ACCOUNT_STATUS",
      publicAccountId: accountSnapshot.publicAccountId,
      status: "LOCKED",
    });
    store.apply({
      v: 1,
      type: "RISK_BREACH",
      publicAccountId: accountSnapshot.publicAccountId,
      status: "BREACH_PROCESSING",
      riskBreachId: "risk-breach-1",
      triggeredRuleIds: ["RULE-1"],
      detectedAt: "2026-09-18T08:02:00.000Z",
    });
    store.apply({ v: 1, type: "ERROR", code: "UNKNOWN_SYMBOL", message: "Unknown symbol" });

    expect(store.getAccount(accountSnapshot.publicAccountId)?.balance).toBe("100000.00000000");
    expect(store.getAccountStatus(accountSnapshot.publicAccountId)).toBe("BREACH_PROCESSING");
    expect(store.getRiskBreach(accountSnapshot.publicAccountId)?.triggeredRuleIds).toEqual([
      "RULE-1",
    ]);
    expect(store.getConnectionSnapshot().error?.code).toBe("UNKNOWN_SYMBOL");
  });
});

describe("native WebSocket lifecycle", () => {
  it("sends AUTH, waits for the initial snapshot, then subscribes and unsubscribes", async () => {
    const store = new TradingRealtimeStore();
    const socket = new FakeSocket();
    const requestTicket = vi.fn(() => Promise.resolve({ ticket: "ticket-1", expiresIn: 30 }));
    const client = new TradingRealtimeClient({
      url: "wss://realtime.example.test/realtime",
      store,
      requestTicket,
      createSocket: () => socket,
    });

    client.start(["EURUSD"]);
    await flushPromises();
    socket.open();
    expect(sentFrame(socket, 0)).toEqual({
      v: 1,
      type: "AUTH",
      token: "ticket-1",
    });
    expect(window.localStorage).toHaveLength(0);
    expect(window.sessionStorage).toHaveLength(0);

    socket.message({ v: 1, type: "AUTH_OK", accounts: [accountSnapshot.publicAccountId] });
    expect(socket.sent).toHaveLength(1);
    socket.message({ v: 1, type: "SNAPSHOT", accounts: [accountSnapshot], quotes: [] });
    expect(sentFrame(socket, 1)).toEqual({
      v: 1,
      type: "SUBSCRIBE",
      symbols: ["EURUSD"],
    });
    expect(store.getConnectionSnapshot().state).toBe("live");

    client.setSymbols(["GBPUSD"]);
    expect(sentFrame(socket, 2)).toEqual({
      v: 1,
      type: "UNSUBSCRIBE",
      symbols: ["EURUSD"],
    });
    expect(sentFrame(socket, 3)).toEqual({
      v: 1,
      type: "SUBSCRIBE",
      symbols: ["GBPUSD"],
    });
    client.stop();
  });

  it("obtains a new ticket and resubscribes after bounded reconnect wait", async () => {
    vi.useFakeTimers();
    const store = new TradingRealtimeStore();
    const sockets: FakeSocket[] = [];
    const tickets = ["ticket-1", "ticket-2"];
    const requestTicket = vi.fn(() =>
      Promise.resolve({
        ticket: tickets[requestTicket.mock.calls.length - 1] ?? "ticket-next",
        expiresIn: 30,
      }),
    );
    const ready = vi.fn();
    const client = new TradingRealtimeClient({
      url: "wss://realtime.example.test/realtime",
      store,
      requestTicket,
      createSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      random: () => 0.5,
      onReady: ready,
    });

    client.start(["EURUSD"]);
    await flushPromises();
    const first = sockets[0];
    if (first === undefined) throw new Error("Expected first socket");
    first.open();
    first.message({ v: 1, type: "AUTH_OK", accounts: [accountSnapshot.publicAccountId] });
    first.message({ v: 1, type: "SNAPSHOT", accounts: [accountSnapshot], quotes: [] });
    first.serverClose();
    expect(store.getConnectionSnapshot().state).toBe("reconnecting");

    await vi.advanceTimersByTimeAsync(1000);
    await flushPromises();
    const second = sockets[1];
    if (second === undefined) throw new Error("Expected reconnect socket");
    second.open();
    expect(sentFrame(second, 0)["token"]).toBe("ticket-2");
    second.message({ v: 1, type: "AUTH_OK", accounts: [accountSnapshot.publicAccountId] });
    second.message({ v: 1, type: "SNAPSHOT", accounts: [accountSnapshot], quotes: [] });
    expect(sentFrame(second, 1)).toMatchObject({
      type: "SUBSCRIBE",
      symbols: ["EURUSD"],
    });
    expect(requestTicket).toHaveBeenCalledTimes(2);
    expect(ready).toHaveBeenNthCalledWith(1, false);
    expect(ready).toHaveBeenNthCalledWith(2, true);
    client.stop();
  });

  it("calls native browser timers without an incompatible client receiver", async () => {
    vi.useFakeTimers();
    const schedule = setTimeout;
    const cancel = clearTimeout;
    const assertNativeReceiver = (receiver: unknown) => {
      if (receiver !== undefined && receiver !== globalThis)
        throw new TypeError("Illegal invocation");
    };
    vi.stubGlobal("setTimeout", function (this: unknown, callback: () => void, delay: number) {
      assertNativeReceiver(this);
      return schedule(callback, delay);
    });
    vi.stubGlobal("clearTimeout", function (this: unknown, timer: ReturnType<typeof setTimeout>) {
      assertNativeReceiver(this);
      cancel(timer);
    });
    const sockets: FakeSocket[] = [];
    const store = new TradingRealtimeStore();
    const client = new TradingRealtimeClient({
      url: "wss://realtime.example.test/realtime",
      store,
      random: () => 0.5,
      requestTicket: () => Promise.resolve({ ticket: "valid", expiresIn: 30 }),
      createSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
    });
    client.start(["EURUSD"]);
    await flushPromises();
    const first = sockets[0]!;
    first.open();
    first.message({ v: 1, type: "AUTH_OK", accounts: [] });
    first.message({ v: 1, type: "SNAPSHOT", accounts: [], quotes: [] });
    first.serverClose();
    expect(first.onmessage).toBeNull();
    await vi.advanceTimersByTimeAsync(1000);
    await flushPromises();
    expect(sockets).toHaveLength(2);
    const second = sockets[1]!;
    second.open();
    second.message({ v: 1, type: "AUTH_OK", accounts: [] });
    second.message({ v: 1, type: "SNAPSHOT", accounts: [], quotes: [] });
    expect(sentFrame(second, 1)).toMatchObject({ type: "SUBSCRIBE", symbols: ["EURUSD"] });
    second.serverClose();
    expect(() => client.stop()).not.toThrow();
    await vi.advanceTimersByTimeAsync(30000);
    expect(sockets).toHaveLength(2);
    vi.unstubAllGlobals();
  });

  it("stops reconnecting after a definitive ticket 401", async () => {
    const store = new TradingRealtimeStore();
    const onSessionExpired = vi.fn();
    const timers: number[] = [];
    const client = new TradingRealtimeClient({
      url: "wss://realtime.example.test/realtime",
      store,
      requestTicket: () =>
        Promise.reject(
          new ApiClientError({
            status: 401,
            code: "AUTHENTICATION_REQUIRED",
            message: "Authentication is required.",
            validation: undefined,
          }),
        ),
      createSocket: () => new FakeSocket(),
      setTimer: (_callback, milliseconds) => {
        timers.push(milliseconds);
        return setTimeout(() => undefined, 60_000);
      },
      onSessionExpired,
    });

    client.start([]);
    await flushPromises();
    expect(store.getConnectionSnapshot().state).toBe("session-expired");
    expect(onSessionExpired).toHaveBeenCalledOnce();
    expect(timers).toHaveLength(0);
  });

  it("caps the reconnect schedule", async () => {
    const store = new TradingRealtimeStore();
    const socket = new FakeSocket();
    const delays: number[] = [];
    const client = new TradingRealtimeClient({
      url: "wss://realtime.example.test/realtime",
      store,
      requestTicket: () => Promise.resolve({ ticket: "ticket-1", expiresIn: 30 }),
      createSocket: () => socket,
      random: () => 0.5,
      setTimer: (_callback, milliseconds) => {
        delays.push(milliseconds);
        return setTimeout(() => undefined, 60_000);
      },
    });
    client.start([] as CanonicalTradingSymbol[]);
    await flushPromises();
    socket.open();
    socket.serverClose();

    expect(delays[0]).toBe(REALTIME_RECONNECT_DELAYS_MS[0]);
    expect(Math.max(...REALTIME_RECONNECT_DELAYS_MS)).toBe(30000);
    client.stop();
  });

  it("releases the active socket handlers on stop", async () => {
    const store = new TradingRealtimeStore();
    const socket = new FakeSocket();
    const client = new TradingRealtimeClient({
      url: "wss://realtime.example.test/realtime",
      store,
      requestTicket: () => Promise.resolve({ ticket: "ticket-1", expiresIn: 30 }),
      createSocket: () => socket,
    });
    client.start([]);
    await flushPromises();
    socket.open();
    client.stop();

    expect(socket.onopen).toBeNull();
    expect(socket.onmessage).toBeNull();
    expect(socket.onclose).toBeNull();
    expect(store.getConnectionSnapshot().state).toBe("offline");
  });
});
