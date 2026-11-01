import { createServer, type Server } from "node:http";
import { once } from "node:events";
import { WebSocket, type RawData } from "ws";
import { createLaunchSymbolRegistry } from "@propfirm/providers";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AcceptedQuote } from "../../market-data/domain/index.js";
import { createHydratedAccountFixture } from "../../runtime/domain/engine-hot-state.fixture.js";
import type { HydratedTradingAccount } from "../../runtime/domain/index.js";
import {
  TraderRealtimeBroadcaster,
  type TraderRealtimeStateSourcePort,
} from "../application/index.js";
import type { TraderRealtimeServerFrame } from "../domain/index.js";
import type { TraderRealtimeRiskFreshness } from "../domain/index.js";
import { TraderRealtimeServer } from "./trader-realtime-server.js";

const NOW = new Date("2026-09-08T12:00:00.000Z");
const ALLOWED_ORIGIN = "http://localhost:3000";

function text(data: RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
  if (data instanceof ArrayBuffer) return Buffer.from(new Uint8Array(data)).toString("utf8");
  return data.toString("utf8");
}

class SourceStub implements TraderRealtimeStateSourcePort {
  readonly accounts = new Map<string, HydratedTradingAccount>();
  readonly quotes = new Map<string, AcceptedQuote>();
  readonly freshness = new Map<string, TraderRealtimeRiskFreshness>();

  account(accountId: string): HydratedTradingAccount | undefined {
    return this.accounts.get(accountId);
  }

  riskFreshness(accountId: string): TraderRealtimeRiskFreshness {
    const account = this.accounts.get(accountId);
    return (
      this.freshness.get(accountId) ?? {
        riskAvailability: account?.riskAvailability ?? "UNAVAILABLE",
        riskAsOf: account?.riskAsOf ?? null,
      }
    );
  }

  latestQuote(symbol: string): AcceptedQuote | undefined {
    return this.quotes.get(symbol);
  }
}

class Inbox {
  readonly frames: TraderRealtimeServerFrame[] = [];
  readonly #waiters = new Set<() => void>();
  readonly closed: Promise<unknown[]>;
  closeCode: number | undefined;
  closeReason: string | undefined;

  constructor(readonly socket: WebSocket) {
    this.closed = once(socket, "close");
    socket.on("close", (code, reason) => {
      this.closeCode = code;
      this.closeReason = reason.toString();
    });
    socket.on("message", (data) => {
      this.frames.push(JSON.parse(text(data)) as TraderRealtimeServerFrame);
      for (const waiter of this.#waiters) waiter();
    });
  }

  async next(
    type: TraderRealtimeServerFrame["type"],
    after = 0,
  ): Promise<TraderRealtimeServerFrame> {
    const existing = this.frames.slice(after).find((frame) => frame.type === type);
    if (existing !== undefined) return existing;
    return new Promise<TraderRealtimeServerFrame>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.#waiters.delete(check);
        reject(
          new Error(
            `Timed out waiting for ${type}; close=${this.closeCode ?? "open"}:${this.closeReason ?? ""}; frames=${this.frames.map((frame) => frame.type).join(",")}`,
          ),
        );
      }, 1_000);
      const check = () => {
        const frame = this.frames.slice(after).find((candidate) => candidate.type === type);
        if (frame === undefined) return;
        clearTimeout(timeout);
        this.#waiters.delete(check);
        resolve(frame);
      };
      this.#waiters.add(check);
    });
  }
}

interface Harness {
  readonly httpServer: Server;
  readonly realtime: TraderRealtimeServer;
  readonly broadcaster: TraderRealtimeBroadcaster;
  readonly source: SourceStub;
  readonly url: string;
}

const activeHarnesses = new Set<Harness>();

async function closeHttp(server: Server): Promise<void> {
  if (!server.listening) return;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error === undefined ? resolve() : reject(error)));
  });
}

async function harness(
  authTimeoutMilliseconds = 100,
  maximumInboundBytes = 1_024,
  heartbeatIntervalMilliseconds = 1_000,
  accountless = false,
  sessionValidationIntervalMilliseconds = 15000,
  sessionExpiresAt = new Date(Date.now() + 60000).toISOString(),
) {
  const httpServer = createServer((_request, response) => {
    response.statusCode = 404;
    response.end();
  });
  const source = new SourceStub();
  const owner = createHydratedAccountFixture("account-owner");
  const other = createHydratedAccountFixture("account-other");
  source.accounts.set(owner.id, owner);
  source.accounts.set(other.id, other);
  source.quotes.set("EURUSD", {
    symbol: "EURUSD",
    bid: "1.1",
    ask: "1.2",
    providerTimestamp: NOW.toISOString(),
    receivedTimestamp: NOW.toISOString(),
    providerId: "feed",
    feedInstanceId: "feed-1",
    rawSymbol: "EUR/USD.provider",
    normalizedSequence: 4n,
    qualityFlags: [],
  });
  const broadcaster = new TraderRealtimeBroadcaster(source, {
    maximumBufferedBytes: 65_536,
    maximumCriticalQueueBytes: 16_384,
    maximumCriticalFrames: 16,
    maximumLossyFrames: 32,
  });
  // [R-08] Model the API route faithfully: POST internal/realtime/tickets/validate is a strict
  // zod object of exactly {userId, sessionId, tokenVersion}; any other key is a 400. The API
  // answers with the authoritative session expiry, which this fake returns alongside the reference.
  const validateSession = vi.fn().mockImplementation((identity: Record<string, unknown>) => {
    if (Object.keys(identity).sort().join(",") !== "sessionId,tokenVersion,userId")
      return Promise.reject(new Error("unrecognized_keys"));
    return Promise.resolve({ ...identity, sessionExpiresAt });
  });
  const authenticate = vi.fn((token: string) => {
    if (!["valid-token", "valid-token-other", "valid-token-session2"].includes(token))
      return Promise.reject(new Error("invalid"));
    if (token === "valid-token-other")
      return Promise.resolve({
        userId: other.userId + "-other",
        sessionId: "session-other",
        tokenVersion: "1",
        sessionExpiresAt,
        accountIds: [other.id],
      });
    return Promise.resolve({
      userId: owner.userId,
      sessionId: token === "valid-token-session2" ? "session-owner2" : "session-owner",
      tokenVersion: "1",
      sessionExpiresAt,
      accountIds: accountless ? [] : [owner.id],
    });
  });
  const realtime = new TraderRealtimeServer({
    server: httpServer,
    authenticator: {
      authenticate,
      validateSession,
    },
    broadcaster,
    symbolRegistry: createLaunchSymbolRegistry(),
    path: "/realtime",
    allowedOrigins: [ALLOWED_ORIGIN],
    authTimeoutMilliseconds,
    heartbeatIntervalMilliseconds,
    maximumInboundBytes,
    sessionValidationIntervalMilliseconds,
    createClientId: () => `client-${Math.random()}`,
  });
  realtime.start();
  httpServer.listen(0, "127.0.0.1");
  await once(httpServer, "listening");
  const address = httpServer.address();
  if (address === null || typeof address === "string") throw new Error("Missing test address");
  const value = {
    httpServer,
    realtime,
    broadcaster,
    source,
    validateSession,
    authenticate,
    url: `ws://127.0.0.1:${address.port}`,
  };
  activeHarnesses.add(value);
  return value;
}

async function connect(url: string, autoPong = true, origin = ALLOWED_ORIGIN): Promise<Inbox> {
  const socket = new WebSocket(url, { autoPong, origin });
  const inbox = new Inbox(socket);
  await once(socket, "open");
  return inbox;
}

async function closeHarness(test: Harness): Promise<void> {
  activeHarnesses.delete(test);
  await test.realtime.stop();
  await closeHttp(test.httpServer);
}

afterEach(async () => {
  await Promise.all([...activeHarnesses].map(closeHarness));
});

describe("TraderRealtimeServer", () => {
  it("upgrades an accountless trader socket and delivers canonical market quotes without private state", async () => {
    const test = await harness(100, 1024, 1000, true);
    const inbox = await connect(test.url + "/realtime");
    inbox.socket.send(JSON.stringify({ v: 1, type: "AUTH", token: "valid-token" }));
    expect(await inbox.next("AUTH_OK")).toMatchObject({ accounts: [] });
    expect(await inbox.next("SNAPSHOT")).toMatchObject({ accounts: [], quotes: [] });
    for (const symbol of ["EURUSD", "GBPUSD", "XAUUSD"]) {
      const after = inbox.frames.length;
      inbox.socket.send(JSON.stringify({ v: 1, type: "SUBSCRIBE", symbols: [symbol, symbol] }));
      await inbox.next("SNAPSHOT", after);
      const quote = { ...test.source.quotes.get("EURUSD")!, symbol };
      test.broadcaster.publishQuote(quote);
      expect(await inbox.next("QUOTE", after)).toMatchObject({
        quote: { symbol, bid: "1.1", ask: "1.2" },
      });
    }
    expect(
      inbox.frames.every(
        (frame) => frame.type !== "ACCOUNT_RISK" && frame.type !== "ACCOUNT_STATUS",
      ),
    ).toBe(true);
  });
  it("authenticates before data, scopes accounts, and supports canonical idempotent subscriptions", async () => {
    const test = await harness();
    const inbox = await connect(`${test.url}/realtime`);
    inbox.socket.send(JSON.stringify({ v: 1, type: "AUTH", token: "valid-token" }));

    expect(await inbox.next("AUTH_OK")).toMatchObject({
      accounts: ["PF-account-owner"],
    });
    const initial = await inbox.next("SNAPSHOT");
    expect(initial).toMatchObject({
      accounts: [{ publicAccountId: "PF-account-owner" }],
      quotes: [],
    });
    expect(JSON.stringify(initial)).not.toContain("PF-account-other");

    inbox.socket.send(JSON.stringify({ v: 1, type: "SUBSCRIBE", symbols: ["EURUSD", "EURUSD"] }));
    const subscribed = await inbox.next("SNAPSHOT", 2);
    expect(subscribed).toMatchObject({ quotes: [{ symbol: "EURUSD", sequence: "4" }] });
    const beforeQuote = inbox.frames.length;
    test.broadcaster.publishQuote({ ...test.source.quotes.get("EURUSD")!, normalizedSequence: 5n });
    await inbox.next("QUOTE", beforeQuote);
    expect(inbox.frames.slice(beforeQuote).filter((frame) => frame.type === "QUOTE")).toHaveLength(
      1,
    );

    inbox.socket.send(JSON.stringify({ v: 1, type: "UNSUBSCRIBE", symbols: ["EURUSD"] }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    const count = inbox.frames.filter((frame) => frame.type === "QUOTE").length;
    test.broadcaster.publishQuote({ ...test.source.quotes.get("EURUSD")!, normalizedSequence: 6n });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(inbox.frames.filter((frame) => frame.type === "QUOTE")).toHaveLength(count);

    const beforeError = inbox.frames.length;
    inbox.socket.send(JSON.stringify({ v: 1, type: "SUBSCRIBE", symbols: ["EUR/USD"] }));
    expect(await inbox.next("ERROR", beforeError)).toMatchObject({ code: "UNKNOWN_SYMBOL" });
    await closeHarness(test);
  });

  it("rejects unauthenticated subscription, invalid auth, and auth timeout", async () => {
    const unauthenticatedTest = await harness();
    const unauthenticated = await connect(`${unauthenticatedTest.url}/realtime`);
    unauthenticated.socket.send(JSON.stringify({ v: 1, type: "SUBSCRIBE", symbols: ["EURUSD"] }));
    expect(await unauthenticated.next("ERROR")).toMatchObject({ code: "AUTH_REQUIRED" });
    await unauthenticated.closed;
    await closeHarness(unauthenticatedTest);

    const invalidTest = await harness();
    const invalid = await connect(`${invalidTest.url}/realtime`);
    invalid.socket.send(JSON.stringify({ v: 1, type: "AUTH", token: "invalid-token" }));
    expect(await invalid.next("ERROR")).toMatchObject({ code: "AUTH_FAILED" });
    await invalid.closed;
    await closeHarness(invalidTest);

    const timeoutTest = await harness(20);
    const timedOut = await connect(`${timeoutTest.url}/realtime?token=valid-token`);
    expect(await timedOut.next("ERROR")).toMatchObject({ code: "AUTH_TIMEOUT" });
    await timedOut.closed;
    await closeHarness(timeoutTest);
  });

  it("rejects a missing or unauthorized browser Origin before WebSocket authentication", async () => {
    const test = await harness();
    for (const options of [{}, { origin: "https://evil.example" }]) {
      const socket = new WebSocket(`${test.url}/realtime`, options);
      socket.on("error", () => undefined);
      const [, response] = (await once(socket, "unexpected-response")) as [
        unknown,
        { statusCode: number },
      ];
      expect(response.statusCode).toBe(403);
    }
    expect(test.realtime.connectionCount).toBe(0);
    await closeHarness(test);
  });

  it("rejects malformed and oversized frames without leaking connections", async () => {
    const malformedTest = await harness();
    const malformed = await connect(`${malformedTest.url}/realtime`);
    malformed.socket.send("not-json");
    expect(await malformed.next("ERROR")).toMatchObject({ code: "MALFORMED_FRAME" });
    await malformed.closed;
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(malformedTest.realtime.connectionCount).toBe(0);
    await closeHarness(malformedTest);

    const binaryTest = await harness();
    const binary = await connect(`${binaryTest.url}/realtime`);
    binary.socket.send(Buffer.from("binary-auth"), { binary: true });
    expect(await binary.next("ERROR")).toMatchObject({ code: "BINARY_FRAME_REJECTED" });
    await binary.closed;
    await closeHarness(binaryTest);

    const oversizedTest = await harness(100, 64);
    const oversized = await connect(`${oversizedTest.url}/realtime`);
    oversized.socket.send(JSON.stringify({ v: 1, type: "AUTH", token: "x".repeat(128) }));
    await oversized.closed;
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(oversizedTest.realtime.connectionCount).toBe(0);
    await closeHarness(oversizedTest);
  });

  it("[freshness fix] returns an explicit unavailable risk snapshot on authenticated reconnect", async () => {
    const test = await harness();
    test.source.freshness.set("account-owner", {
      riskAvailability: "UNAVAILABLE",
      riskAsOf: "2026-09-08T11:59:00.000Z",
    });
    const inbox = await connect(`${test.url}/realtime`);
    inbox.socket.send(JSON.stringify({ v: 1, type: "AUTH", token: "valid-token" }));

    const snapshot = await inbox.next("SNAPSHOT");
    expect(snapshot).toMatchObject({
      accounts: [
        {
          publicAccountId: "PF-account-owner",
          balance: "100100",
          riskAvailability: "UNAVAILABLE",
          riskAsOf: "2026-09-08T11:59:00.000Z",
          equity: null,
          floatingPnl: null,
          usedMargin: null,
          freeMargin: null,
        },
      ],
    });
    expect(JSON.stringify(snapshot)).not.toContain("PF-account-other");
    await closeHarness(test);
  });

  it("cleans authenticated clients and heartbeat resources on Engine shutdown", async () => {
    const test = await harness();
    const inbox = await connect(`${test.url}/realtime`);
    inbox.socket.send(JSON.stringify({ v: 1, type: "AUTH", token: "valid-token" }));
    await inbox.next("AUTH_OK");
    expect(test.realtime.connectionCount).toBe(1);
    expect(test.broadcaster.clientCount).toBe(1);

    const closed = inbox.closed;
    await closeHarness(test);
    await closed;
    expect(test.realtime.connectionCount).toBe(0);
    expect(test.broadcaster.clientCount).toBe(0);
  });

  it("terminates a heartbeat-dead client and removes its subscription state", async () => {
    const test = await harness(100, 1_024, 10);
    const inbox = await connect(`${test.url}/realtime`, false);
    inbox.socket.send(JSON.stringify({ v: 1, type: "AUTH", token: "valid-token" }));
    await inbox.next("AUTH_OK");

    await inbox.closed;
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(test.realtime.connectionCount).toBe(0);
    expect(test.broadcaster.clientCount).toBe(0);
    await closeHarness(test);
  });
  it("targets session revocation and immediately clears broadcaster subscriptions", async () => {
    const test = await harness();
    const first = await connect(test.url + "/realtime");
    const second = await connect(test.url + "/realtime");
    for (const inbox of [first, second]) {
      inbox.socket.send(JSON.stringify({ v: 1, type: "AUTH", token: "valid-token" }));
      await inbox.next("AUTH_OK");
      inbox.socket.send(JSON.stringify({ v: 1, type: "SUBSCRIBE", symbols: ["EURUSD"] }));
      await inbox.next("SNAPSHOT", 2);
    }
    const userId = test.source.accounts.get("account-owner")!.userId;
    test.realtime.revoke("unrelated-user", "session-owner");
    test.realtime.revoke(userId, "unrelated-session");
    expect(test.broadcaster.clientCount).toBe(2);
    test.realtime.revoke(userId, "session-owner");
    expect(test.broadcaster.clientCount).toBe(0);
    expect(test.realtime.connectionCount).toBe(0);
    await Promise.all([first.closed, second.closed]);
    const count = first.frames.length;
    test.broadcaster.publishQuote(test.source.quotes.get("EURUSD")!);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(first.frames).toHaveLength(count);
  });

  it("enforces authoritative session expiration on an idle live socket", async () => {
    const test = await harness(
      100,
      1024,
      1000,
      false,
      100,
      new Date(Date.now() + 80).toISOString(),
    );
    const inbox = await connect(test.url + "/realtime");
    inbox.socket.send(JSON.stringify({ v: 1, type: "AUTH", token: "valid-token" }));
    await inbox.next("AUTH_OK");
    await inbox.closed;
    expect(test.broadcaster.clientCount).toBe(0);
    expect(test.realtime.connectionCount).toBe(0);
  });

  it("closes when a lost notification is discovered by fallback validation", async () => {
    const test = await harness(100, 1024, 1000, false, 100);
    test.validateSession.mockRejectedValue(new Error("durable session revoked"));
    const inbox = await connect(test.url + "/realtime");
    inbox.socket.send(JSON.stringify({ v: 1, type: "AUTH", token: "valid-token" }));
    await inbox.next("AUTH_OK");
    await inbox.closed;
    expect(test.validateSession).toHaveBeenCalledOnce();
    expect(test.broadcaster.clientCount).toBe(0);
  });

  it("blocks delivery while validation is outstanding and closes by the lease deadline", async () => {
    const test = await harness(100, 1024, 1000, false, 100);
    test.validateSession.mockImplementation(() => new Promise(() => undefined));
    const inbox = await connect(test.url + "/realtime");
    inbox.socket.send(JSON.stringify({ v: 1, type: "AUTH", token: "valid-token" }));
    await inbox.next("AUTH_OK");
    inbox.socket.send(JSON.stringify({ v: 1, type: "SUBSCRIBE", symbols: ["EURUSD"] }));
    await inbox.next("SNAPSHOT", 2);
    await vi.waitFor(() => expect(test.validateSession).toHaveBeenCalledOnce(), { interval: 5 });
    const count = inbox.frames.filter((frame) => frame.type === "QUOTE").length;
    test.broadcaster.publishQuote(test.source.quotes.get("EURUSD")!);
    await inbox.closed;
    expect(inbox.frames.filter((frame) => frame.type === "QUOTE")).toHaveLength(count);
    expect(test.broadcaster.clientCount).toBe(0);
  });

  it("preserves other sessions and users on targeted revoke, then closes only the intended user on logout-all", async () => {
    const test = await harness();
    const first = await connect(test.url + "/realtime");
    const sameUser = await connect(test.url + "/realtime");
    const otherUser = await connect(test.url + "/realtime");
    for (const [inbox, token] of [
      [first, "valid-token"],
      [sameUser, "valid-token-session2"],
      [otherUser, "valid-token-other"],
    ] as const) {
      inbox.socket.send(JSON.stringify({ v: 1, type: "AUTH", token }));
      await inbox.next("AUTH_OK");
    }
    const userId = test.source.accounts.get("account-owner")!.userId;
    test.realtime.revoke(userId, "session-owner");
    await first.closed;
    expect(test.broadcaster.clientCount).toBe(2);
    test.realtime.revoke(userId);
    await sameUser.closed;
    expect(test.broadcaster.clientCount).toBe(1);
    otherUser.socket.send(JSON.stringify({ v: 1, type: "SUBSCRIBE", symbols: ["EURUSD"] }));
    await otherUser.next("SNAPSHOT", 2);
    test.broadcaster.publishQuote(test.source.quotes.get("EURUSD")!);
    await otherUser.next("QUOTE");
  });
  it("cannot resurrect an authenticating socket after a concurrent revocation notification", async () => {
    const test = await harness();
    const identity = {
      userId: test.source.accounts.get("account-owner")!.userId,
      sessionId: "session-owner",
      tokenVersion: "1",
      sessionExpiresAt: new Date(Date.now() + 60000).toISOString(),
      accountIds: ["account-owner"],
    };
    let resolveAuth!: (value: typeof identity) => void;
    test.authenticate.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveAuth = resolve;
        }),
    );
    const inbox = await connect(test.url + "/realtime");
    inbox.socket.send(JSON.stringify({ v: 1, type: "AUTH", token: "valid-token" }));
    await vi.waitFor(() => expect(test.authenticate).toHaveBeenCalledOnce(), { interval: 5 });
    test.realtime.revoke(identity.userId, identity.sessionId);
    resolveAuth(identity);
    await inbox.closed;
    expect(test.broadcaster.clientCount).toBe(0);
    expect(
      inbox.frames.some((frame) => frame.type === "AUTH_OK" || frame.type === "SNAPSHOT"),
    ).toBe(false);
  });

  it("blocks an expired broadcaster delivery even before a delayed expiry timer executes", async () => {
    const test = await harness(
      100,
      1024,
      1000,
      false,
      15000,
      new Date(Date.now() + 150).toISOString(),
    );
    const inbox = await connect(test.url + "/realtime");
    inbox.socket.send(JSON.stringify({ v: 1, type: "AUTH", token: "valid-token" }));
    await inbox.next("AUTH_OK");
    inbox.socket.send(JSON.stringify({ v: 1, type: "SUBSCRIBE", symbols: ["EURUSD"] }));
    await inbox.next("SNAPSHOT", 2);
    // Deliberately keep the event loop busy across the session expiry boundary.
    const until = Date.now() + 160;
    while (Date.now() < until) {
      /* delayed timers */
    }
    test.broadcaster.publishQuote(test.source.quotes.get("EURUSD")!);
    expect(test.broadcaster.clientCount).toBe(0);
    await inbox.closed;
    expect(inbox.frames.some((frame) => frame.type === "QUOTE")).toBe(false);
  });
  it("allows an authenticating socket when concurrent revocation targets another session or user", async () => {
    const test = await harness();
    const identity = {
      userId: test.source.accounts.get("account-owner")!.userId,
      sessionId: "session-owner",
      tokenVersion: "1",
      sessionExpiresAt: new Date(Date.now() + 60000).toISOString(),
      accountIds: ["account-owner"],
    };
    let resolveAuth!: (value: typeof identity) => void;
    test.authenticate.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveAuth = resolve;
        }),
    );
    const inbox = await connect(test.url + "/realtime");
    inbox.socket.send(JSON.stringify({ v: 1, type: "AUTH", token: "valid-token" }));
    await vi.waitFor(() => expect(test.authenticate).toHaveBeenCalledOnce(), { interval: 5 });
    test.realtime.revoke(identity.userId, "another-session");
    test.realtime.revoke("another-user");
    resolveAuth(identity);
    await inbox.next("AUTH_OK");
    expect(test.broadcaster.clientCount).toBe(1);
  });
  it("preserves subscription intents while validation is pending and reconciles current risk/quotes on success", async () => {
    const test = await harness(100, 1024, 1000, false, 1000);
    let completeValidation!: () => void;
    test.validateSession.mockImplementation(
      (identity) =>
        new Promise((resolve) => {
          completeValidation = () =>
            resolve({ ...identity, sessionExpiresAt: new Date(Date.now() + 60000).toISOString() });
        }),
    );
    const inbox = await connect(test.url + "/realtime");
    inbox.socket.send(JSON.stringify({ v: 1, type: "AUTH", token: "valid-token" }));
    await inbox.next("AUTH_OK");
    inbox.socket.send(JSON.stringify({ v: 1, type: "SUBSCRIBE", symbols: ["EURUSD"] }));
    await inbox.next("SNAPSHOT", 2);
    await vi.waitFor(() => expect(test.validateSession).toHaveBeenCalledOnce(), { interval: 5 });
    const before = inbox.frames.length;
    const subscribe = vi.spyOn(test.broadcaster, "subscribe");
    const unsubscribe = vi.spyOn(test.broadcaster, "unsubscribe");
    inbox.socket.send(JSON.stringify({ v: 1, type: "UNSUBSCRIBE", symbols: ["EURUSD"] }));
    inbox.socket.send(JSON.stringify({ v: 1, type: "SUBSCRIBE", symbols: ["GBPUSD"] }));
    await vi.waitFor(
      () => {
        expect(subscribe).toHaveBeenCalledOnce();
        expect(unsubscribe).toHaveBeenCalledOnce();
      },
      { interval: 5 },
    );
    const updated = {
      ...test.source.accounts.get("account-owner")!,
      balance: "100200",
      equitySnapshot: "100225",
    };
    test.source.accounts.set(updated.id, updated);
    const quote = {
      ...test.source.quotes.get("EURUSD")!,
      symbol: "GBPUSD",
      bid: "1.3",
      ask: "1.4",
      normalizedSequence: 9n,
    };
    test.source.quotes.set("GBPUSD", quote);
    test.broadcaster.publishAccountRisk({
      accountId: updated.id,
      publicAccountId: updated.publicAccountId,
      status: updated.status,
      balance: updated.balance,
      riskAsOf: updated.riskAsOf!,
      snapshot: {
        floatingPnl: updated.floatingPnlSnapshot,
        equity: updated.equitySnapshot,
        usedMargin: updated.usedMarginSnapshot,
        freeMargin: updated.freeMarginSnapshot,
      },
    });
    test.broadcaster.publishQuote(quote);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(inbox.frames).toHaveLength(before);
    completeValidation();
    expect(await inbox.next("SNAPSHOT", before)).toMatchObject({
      accounts: [{ balance: "100200", equity: "100225" }],
      quotes: [{ symbol: "GBPUSD", bid: "1.3", ask: "1.4", sequence: "9" }],
    });
    const snapshot = inbox.frames.slice(before).find((frame) => frame.type === "SNAPSHOT");
    expect(snapshot?.type === "SNAPSHOT" && snapshot.quotes.map((entry) => entry.symbol)).toEqual([
      "GBPUSD",
    ]);
    expect(await inbox.next("ACCOUNT_RISK", before)).toMatchObject({
      account: { balance: "100200", equity: "100225" },
    });
    expect(await inbox.next("QUOTE", before)).toMatchObject({
      quote: { symbol: "GBPUSD", sequence: "9" },
    });
    const after = inbox.frames.length;
    test.broadcaster.publishQuote(test.source.quotes.get("EURUSD")!);
    test.broadcaster.publishQuote({ ...quote, normalizedSequence: 10n });
    expect(await inbox.next("QUOTE", after)).toMatchObject({
      quote: { symbol: "GBPUSD", sequence: "10" },
    });
    expect(inbox.frames.slice(before).some((frame) => frame.type === "ACCOUNT_RISK")).toBe(true);
  });

  it("[R-08] keeps a healthy socket open across repeated re-validation and sends only the session reference", async () => {
    // 400 ms lease -> a validation every 200 ms; wait for 4 completed cycles.
    const test = await harness(100, 1024, 1000, false, 400);
    const inbox = await connect(test.url + "/realtime");
    inbox.socket.send(JSON.stringify({ v: 1, type: "AUTH", token: "valid-token" }));
    await inbox.next("AUTH_OK");
    const userId = test.source.accounts.get("account-owner")!.userId;

    await vi.waitFor(
      () => expect(test.validateSession.mock.calls.length).toBeGreaterThanOrEqual(4),
      {
        interval: 10,
        timeout: 4_000,
      },
    );
    // Every call carries exactly the three contract fields: never sessionExpiresAt/accountIds.
    for (const [sent] of test.validateSession.mock.calls)
      expect(sent).toStrictEqual({ userId, sessionId: "session-owner", tokenVersion: "1" });
    expect(inbox.socket.readyState).toBe(WebSocket.OPEN);
    expect(inbox.closeCode).toBeUndefined();
    expect(test.realtime.connectionCount).toBe(1);
    expect(test.broadcaster.clientCount).toBe(1);
    // Initial snapshot plus one reconciliation snapshot per successful validation.
    expect(inbox.frames.filter((frame) => frame.type === "SNAPSHOT").length).toBeGreaterThanOrEqual(
      test.validateSession.mock.calls.length,
    );
    expect(inbox.frames.some((frame) => frame.type === "ERROR")).toBe(false);
  });

  it("[R-08] still closes with 4401 when a later re-validation reports the session revoked", async () => {
    const test = await harness(100, 1024, 1000, false, 400);
    const inbox = await connect(test.url + "/realtime");
    inbox.socket.send(JSON.stringify({ v: 1, type: "AUTH", token: "valid-token" }));
    await inbox.next("AUTH_OK");
    await vi.waitFor(
      () => expect(test.validateSession.mock.calls.length).toBeGreaterThanOrEqual(2),
      {
        interval: 10,
        timeout: 4_000,
      },
    );
    expect(inbox.socket.readyState).toBe(WebSocket.OPEN);

    test.validateSession.mockRejectedValue(new Error("401 REALTIME_TICKET_SESSION_INVALID"));
    await inbox.closed;
    expect(inbox.closeCode).toBe(4401);
    expect(inbox.closeReason).toBe("Trader authentication failed");
    expect(inbox.frames.some((frame) => frame.type === "ERROR")).toBe(true);
    expect(test.broadcaster.clientCount).toBe(0);
    expect(test.realtime.connectionCount).toBe(0);
  });
});
