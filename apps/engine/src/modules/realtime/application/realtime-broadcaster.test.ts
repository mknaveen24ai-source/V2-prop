import { describe, expect, it } from "vitest";
import type { AcceptedQuote } from "../../market-data/domain/index.js";
import type { LiveRiskAccountUpdate } from "../../risk/application/index.js";
import { createHydratedAccountFixture } from "../../runtime/domain/engine-hot-state.fixture.js";
import type { HydratedTradingAccount } from "../../runtime/domain/index.js";
import type { TraderRealtimeSocket, TraderRealtimeStateSourcePort } from "./ports.js";
import { TraderRealtimeBroadcaster } from "./realtime-broadcaster.js";
import type { TraderRealtimeServerFrame } from "../domain/index.js";
import type { TraderRealtimeRiskFreshness } from "../domain/index.js";

const NOW = new Date("2026-09-08T12:00:00.000Z");

function quote(sequence: bigint, bid = "1.10000001", ask = "1.10000002"): AcceptedQuote {
  return Object.freeze({
    symbol: "EURUSD",
    bid,
    ask,
    providerTimestamp: NOW.toISOString(),
    receivedTimestamp: NOW.toISOString(),
    providerId: "feed",
    feedInstanceId: "feed-1",
    rawSymbol: "EUR/USD.provider",
    normalizedSequence: sequence,
    qualityFlags: Object.freeze([]),
  });
}

class SocketStub implements TraderRealtimeSocket {
  readyState = 1;
  bufferedAmount = 0;
  readonly sent: string[] = [];
  readonly callbacks: Array<(error?: Error) => void> = [];
  readonly closes: Array<readonly [number | undefined, string | undefined]> = [];
  terminated = false;
  autoComplete = true;

  send(data: string, callback?: (error?: Error) => void): void {
    this.sent.push(data);
    if (callback === undefined) return;
    if (this.autoComplete) callback();
    else this.callbacks.push(callback);
  }

  close(code?: number, reason?: string): void {
    this.closes.push([code, reason]);
    this.readyState = 3;
  }

  terminate(): void {
    this.terminated = true;
    this.readyState = 3;
  }

  completeNext(error?: Error): void {
    this.callbacks.shift()?.(error);
  }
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

function broadcaster(source: SourceStub, serialize?: (frame: TraderRealtimeServerFrame) => string) {
  return new TraderRealtimeBroadcaster(
    source,
    {
      maximumBufferedBytes: 1_024,
      maximumCriticalQueueBytes: 512,
      maximumCriticalFrames: 4,
      maximumLossyFrames: 4,
    },
    serialize,
  );
}

function broadcasterWithBounds(
  source: SourceStub,
  bounds: Partial<{
    maximumBufferedBytes: number;
    maximumCriticalQueueBytes: number;
    maximumCriticalFrames: number;
    maximumLossyFrames: number;
  }> = {},
) {
  return new TraderRealtimeBroadcaster(source, {
    maximumBufferedBytes: 65_536,
    maximumCriticalQueueBytes: 65_536,
    maximumCriticalFrames: 8,
    maximumLossyFrames: 4,
    ...bounds,
  });
}

function withEquity(account: HydratedTradingAccount, equity: string): HydratedTradingAccount {
  return {
    ...account,
    equitySnapshot: equity,
    freeMarginSnapshot: equity,
    riskAvailability: "AVAILABLE",
    riskAsOf: NOW.toISOString(),
  };
}

function riskUpdate(account: HydratedTradingAccount): LiveRiskAccountUpdate {
  return {
    accountId: account.id,
    publicAccountId: account.publicAccountId,
    status: account.status,
    balance: account.balance,
    riskAsOf: account.riskAsOf ?? NOW.toISOString(),
    snapshot: {
      floatingPnl: account.floatingPnlSnapshot,
      equity: account.equitySnapshot,
      usedMargin: account.usedMarginSnapshot,
      freeMargin: account.freeMarginSnapshot,
    },
  };
}

function publishEquity(
  realtime: TraderRealtimeBroadcaster,
  source: SourceStub,
  account: HydratedTradingAccount,
  equity: string,
): HydratedTradingAccount {
  const updated = withEquity(account, equity);
  source.accounts.set(updated.id, updated);
  realtime.publishAccountRisk(riskUpdate(updated));
  return updated;
}

function breachUpdate(account: HydratedTradingAccount): LiveRiskAccountUpdate {
  return {
    accountId: account.id,
    publicAccountId: account.publicAccountId,
    status: "BREACH_PROCESSING",
    balance: account.balance,
    riskAsOf: account.riskAsOf ?? NOW.toISOString(),
    snapshot: {
      floatingPnl: account.floatingPnlSnapshot,
      equity: account.equitySnapshot,
      usedMargin: account.usedMarginSnapshot,
      freeMargin: account.freeMarginSnapshot,
    },
    breach: {
      riskBreachId: "breach-1",
      tradingAccountId: account.id,
      lifecycleVersion: account.version,
      breachKey: `${account.id}:breach`,
      ruleType: "DAILY_LOSS",
      status: "CLAIMED",
      evidence: {
        triggeredRuleIds: ["RISK-CH-DL-005"],
        ruleSnapshotVersion: 1,
        brokerTradingDay: "2026-09-08",
        observedBalance: account.balance,
        observedEquity: account.equitySnapshot,
      },
      detectedAt: NOW,
      finalizedAt: null,
    },
  };
}

function frames(socket: SocketStub): TraderRealtimeServerFrame[] {
  return socket.sent.map((value) => JSON.parse(value) as TraderRealtimeServerFrame);
}

describe("TraderRealtimeBroadcaster", () => {
  it("serializes one immutable quote frame for multiple subscribed clients", () => {
    const source = new SourceStub();
    const first = new SocketStub();
    const second = new SocketStub();
    let serializations = 0;
    const realtime = broadcaster(source, (frame) => {
      serializations += 1;
      return JSON.stringify(frame);
    });
    realtime.registerClient("first", first, []);
    realtime.registerClient("second", second, []);
    realtime.subscribe("first", ["EURUSD", "EURUSD"]);
    realtime.subscribe("second", ["EURUSD"]);

    realtime.publishQuote(quote(1n));

    expect(serializations).toBe(1);
    expect(first.sent).toHaveLength(1);
    expect(second.sent).toEqual(first.sent);
    expect(frames(first)[0]).toMatchObject({
      v: 1,
      type: "QUOTE",
      quote: { symbol: "EURUSD", bid: "1.10000001", ask: "1.10000002", sequence: "1" },
    });
    expect(first.sent[0]).not.toContain("EUR/USD.provider");

    realtime.unsubscribe("first", ["EURUSD", "EURUSD"]);
    realtime.publishQuote(quote(2n));
    expect(first.sent).toHaveLength(1);
    expect(second.sent).toHaveLength(2);
  });

  it("bounds a slow quote backlog and coalesces a symbol to its newest frame", () => {
    const source = new SourceStub();
    const socket = new SocketStub();
    socket.bufferedAmount = 2_000;
    const realtime = broadcaster(source);
    realtime.registerClient("slow", socket, []);
    realtime.subscribe("slow", ["EURUSD"]);

    realtime.publishQuote(quote(1n, "1.1", "1.2"));
    realtime.publishQuote(quote(2n, "1.3", "1.4"));
    expect(realtime.clientBackpressure("slow")).toMatchObject({ lossyFrames: 1 });
    expect(socket.sent).toEqual([]);

    socket.bufferedAmount = 0;
    realtime.flushClient("slow");
    expect(frames(socket)[0]).toMatchObject({
      type: "QUOTE",
      quote: { bid: "1.3", ask: "1.4", sequence: "2" },
    });
  });

  it("queues critical account state ahead of lossy work and never silently drops it", () => {
    const source = new SourceStub();
    const account: HydratedTradingAccount = {
      ...createHydratedAccountFixture("account-1"),
      status: "BREACH_PROCESSING",
    };
    source.accounts.set(account.id, account);
    const socket = new SocketStub();
    socket.autoComplete = false;
    const realtime = broadcaster(source);
    realtime.registerClient("client", socket, [account.id]);
    realtime.subscribe("client", ["EURUSD"]);

    realtime.publishQuote(quote(1n));
    realtime.publishAccountStatus(account.id);
    realtime.publishRiskBreach(breachUpdate(account));
    expect(realtime.clientBackpressure("client")).toMatchObject({ criticalFrames: 2 });

    socket.completeNext();
    expect(frames(socket)[1]).toMatchObject({
      type: "ACCOUNT_STATUS",
      status: "BREACH_PROCESSING",
    });
    socket.completeNext();
    expect(frames(socket)[2]).toMatchObject({ type: "RISK_BREACH", riskBreachId: "breach-1" });
  });

  it("disconnects an irrecoverably stalled client rather than dropping critical state", () => {
    const source = new SourceStub();
    const account: HydratedTradingAccount = {
      ...createHydratedAccountFixture("account-1"),
      status: "BREACH_PROCESSING",
    };
    source.accounts.set(account.id, account);
    const socket = new SocketStub();
    socket.bufferedAmount = 2_000;
    const realtime = broadcaster(source);
    realtime.registerClient("stalled", socket, [account.id]);

    realtime.publishAccountStatus(account.id);

    expect(socket.terminated).toBe(true);
    expect(socket.closes[0]?.[0]).toBe(1013);
    expect(realtime.clientCount).toBe(0);
  });

  it("scopes risk and breach events to the authenticated account owner", () => {
    const source = new SourceStub();
    const firstAccount = createHydratedAccountFixture("account-1");
    const secondAccount = createHydratedAccountFixture("account-2");
    source.accounts.set(firstAccount.id, firstAccount);
    source.accounts.set(secondAccount.id, secondAccount);
    const owner = new SocketStub();
    const other = new SocketStub();
    const realtime = broadcaster(source);
    realtime.registerClient("owner", owner, [firstAccount.id]);
    realtime.registerClient("other", other, [secondAccount.id]);

    const breachedAccount: HydratedTradingAccount = {
      ...firstAccount,
      status: "BREACH_PROCESSING",
      floatingPnlSnapshot: "-6000.125",
      equitySnapshot: "94099.875",
      usedMarginSnapshot: "3333.33333334",
      freeMarginSnapshot: "90766.54166666",
    };
    source.accounts.set(breachedAccount.id, breachedAccount);
    const update = breachUpdate(breachedAccount);
    realtime.publishAccountRisk(update);
    realtime.publishRiskBreach(update);

    expect(frames(owner).map((frame) => frame.type)).toEqual(["ACCOUNT_RISK", "RISK_BREACH"]);
    expect(frames(owner)[0]).toMatchObject({
      type: "ACCOUNT_RISK",
      account: {
        publicAccountId: firstAccount.publicAccountId,
        status: "BREACH_PROCESSING",
        floatingPnl: "-6000.125",
        equity: "94099.875",
        usedMargin: "3333.33333334",
        freeMargin: "90766.54166666",
        riskAvailability: "AVAILABLE",
        riskAsOf: "2026-09-02T12:00:00.000Z",
      },
    });
    expect(other.sent).toEqual([]);
  });

  it("provides a fresh reconnect snapshot reflecting BREACH_PROCESSING", () => {
    const source = new SourceStub();
    const account: HydratedTradingAccount = {
      ...createHydratedAccountFixture("account-1"),
      status: "BREACH_PROCESSING",
    };
    source.accounts.set(account.id, account);
    source.quotes.set("EURUSD", quote(9n));
    const socket = new SocketStub();
    const realtime = broadcaster(source);
    realtime.registerClient("reconnect", socket, [account.id]);
    realtime.subscribe("reconnect", ["EURUSD"]);

    realtime.sendSnapshot("reconnect");

    expect(frames(socket)[0]).toMatchObject({
      type: "SNAPSHOT",
      accounts: [
        {
          publicAccountId: account.publicAccountId,
          status: "BREACH_PROCESSING",
          balance: "100100",
          riskAvailability: "AVAILABLE",
          riskAsOf: "2026-09-02T12:00:00.000Z",
          equity: "100125",
          floatingPnl: "25",
          usedMargin: "1000",
          freeMargin: "99125",
        },
      ],
      quotes: [{ symbol: "EURUSD", bid: "1.10000001", ask: "1.10000002" }],
    });
  });

  it("[freshness fix] marks stale live risk unavailable without hiding durable account state or faking zeroes", () => {
    const source = new SourceStub();
    const account = createHydratedAccountFixture("account-1");
    source.accounts.set(account.id, account);
    source.freshness.set(account.id, {
      riskAvailability: "UNAVAILABLE",
      riskAsOf: "2026-09-02T12:00:00.000Z",
    });
    const socket = new SocketStub();
    const realtime = broadcaster(source);
    realtime.registerClient("reconnect", socket, [account.id]);

    realtime.sendSnapshot("reconnect");

    expect(frames(socket)[0]).toMatchObject({
      type: "SNAPSHOT",
      accounts: [
        {
          publicAccountId: account.publicAccountId,
          status: "ACTIVE",
          balance: "100100",
          riskAvailability: "UNAVAILABLE",
          riskAsOf: "2026-09-02T12:00:00.000Z",
          equity: null,
          floatingPnl: null,
          usedMargin: null,
          freeMargin: null,
        },
      ],
    });
  });

  it("[freshness fix] keeps an unready reconnect snapshot unavailable but publishes a fresh current-tick update", () => {
    const source = new SourceStub();
    const account = createHydratedAccountFixture("account-1");
    source.accounts.set(account.id, account);
    source.freshness.set(account.id, {
      riskAvailability: "UNAVAILABLE",
      riskAsOf: account.riskAsOf,
    });
    const socket = new SocketStub();
    const realtime = broadcaster(source);
    realtime.registerClient("client", socket, [account.id]);

    realtime.sendSnapshot("client");
    realtime.publishAccountRisk({
      ...riskUpdate(account),
      riskAsOf: NOW.toISOString(),
      snapshot: {
        floatingPnl: "-10",
        equity: "99990",
        usedMargin: "3333.33333334",
        freeMargin: "96656.66666666",
      },
    });

    expect(frames(socket)[0]).toMatchObject({
      type: "SNAPSHOT",
      accounts: [
        {
          riskAvailability: "UNAVAILABLE",
          equity: null,
          floatingPnl: null,
          usedMargin: null,
          freeMargin: null,
        },
      ],
    });
    expect(frames(socket)[1]).toMatchObject({
      type: "ACCOUNT_RISK",
      account: {
        riskAvailability: "AVAILABLE",
        riskAsOf: "2026-09-08T12:00:00.000Z",
        floatingPnl: "-10",
        equity: "99990",
        usedMargin: "3333.33333334",
        freeMargin: "96656.66666666",
      },
    });
    expect(
      typeof (frames(socket)[1] as Extract<TraderRealtimeServerFrame, { type: "ACCOUNT_RISK" }>)
        .account.equity,
    ).toBe("string");
  });

  it("[account-risk lossless] delivers slow-client equities 100001, 100002 and 100003 in order", () => {
    const source = new SourceStub();
    const socket = new SocketStub();
    socket.autoComplete = false;
    const realtime = broadcasterWithBounds(source);
    let account = createHydratedAccountFixture("account-1");
    source.accounts.set(account.id, account);
    realtime.registerClient("slow", socket, [account.id]);

    account = publishEquity(realtime, source, account, "100001");
    account = publishEquity(realtime, source, account, "100002");
    publishEquity(realtime, source, account, "100003");

    expect(realtime.clientBackpressure("slow")).toMatchObject({
      criticalFrames: 2,
      lossyFrames: 0,
    });
    socket.completeNext();
    socket.completeNext();
    expect(
      frames(socket).map((frame) =>
        frame.type === "ACCOUNT_RISK" ? frame.account.equity : undefined,
      ),
    ).toEqual(["100001", "100002", "100003"]);
    expect(realtime.clientCount).toBe(1);
    expect(socket.terminated).toBe(false);
  });

  it("[account-risk lossless] never routes ACCOUNT_RISK through the lossy quote map", () => {
    const source = new SourceStub();
    const socket = new SocketStub();
    socket.autoComplete = false;
    const realtime = broadcasterWithBounds(source);
    let account = createHydratedAccountFixture("account-1");
    source.accounts.set(account.id, account);
    realtime.registerClient("client", socket, [account.id]);

    account = publishEquity(realtime, source, account, "100001");
    publishEquity(realtime, source, account, "100002");

    expect(realtime.clientBackpressure("client")).toMatchObject({
      criticalFrames: 1,
      lossyFrames: 0,
    });
    expect(realtime.clientBackpressure("client")?.criticalBytes).toBeGreaterThan(0);
  });

  it("[account-risk lossless] preserves every ordered frame through reliable queue capacity", () => {
    const source = new SourceStub();
    const socket = new SocketStub();
    socket.autoComplete = false;
    const realtime = broadcasterWithBounds(source, { maximumCriticalFrames: 4 });
    let account = createHydratedAccountFixture("account-1");
    source.accounts.set(account.id, account);
    realtime.registerClient("client", socket, [account.id]);

    for (const equity of ["100001", "100002", "100003", "100004", "100005"]) {
      account = publishEquity(realtime, source, account, equity);
    }
    expect(realtime.clientBackpressure("client")).toMatchObject({ criticalFrames: 4 });

    for (let index = 0; index < 4; index += 1) socket.completeNext();
    expect(
      frames(socket).map((frame) =>
        frame.type === "ACCOUNT_RISK" ? frame.account.equity : undefined,
      ),
    ).toEqual(["100001", "100002", "100003", "100004", "100005"]);
    expect(socket.terminated).toBe(false);
  });

  it("[account-risk lossless] disconnects on reliable overflow instead of dropping ACCOUNT_RISK", () => {
    const source = new SourceStub();
    const socket = new SocketStub();
    socket.autoComplete = false;
    const realtime = broadcasterWithBounds(source, { maximumCriticalFrames: 2 });
    let account = createHydratedAccountFixture("account-1");
    source.accounts.set(account.id, account);
    realtime.registerClient("client", socket, [account.id]);

    for (const equity of ["100001", "100002", "100003", "100004"]) {
      account = publishEquity(realtime, source, account, equity);
    }

    expect(socket.terminated).toBe(true);
    expect(socket.closes[0]?.[0]).toBe(1013);
    expect(realtime.clientCount).toBe(0);
    expect(frames(socket)).toHaveLength(1);
  });

  it("[account-risk lossless] preserves bounded quote coalescing separately", () => {
    const source = new SourceStub();
    const socket = new SocketStub();
    socket.bufferedAmount = 65_537;
    const realtime = broadcasterWithBounds(source);
    realtime.registerClient("client", socket, []);
    realtime.subscribe("client", ["EURUSD"]);

    realtime.publishQuote(quote(1n, "1.1", "1.2"));
    realtime.publishQuote(quote(2n, "1.3", "1.4"));

    expect(realtime.clientBackpressure("client")).toMatchObject({
      criticalFrames: 0,
      lossyFrames: 1,
    });
    socket.bufferedAmount = 0;
    realtime.flushClient("client");
    expect(frames(socket)[0]).toMatchObject({
      type: "QUOTE",
      quote: { bid: "1.3", ask: "1.4", sequence: "2" },
    });
  });

  it("[account-risk lossless] keeps ACCOUNT_STATUS in the ordered reliable queue", () => {
    const source = new SourceStub();
    const socket = new SocketStub();
    socket.autoComplete = false;
    const realtime = broadcasterWithBounds(source);
    const account = createHydratedAccountFixture("account-1");
    source.accounts.set(account.id, account);
    realtime.registerClient("client", socket, [account.id]);

    realtime.publishAccountStatus(account.id);
    source.accounts.set(account.id, { ...account, status: "BREACH_PROCESSING" });
    realtime.publishAccountStatus(account.id);
    socket.completeNext();

    expect(frames(socket)).toMatchObject([
      { type: "ACCOUNT_STATUS", status: "ACTIVE" },
      { type: "ACCOUNT_STATUS", status: "BREACH_PROCESSING" },
    ]);
  });

  it("[account-risk lossless] keeps RISK_BREACH in the ordered reliable queue", () => {
    const source = new SourceStub();
    const socket = new SocketStub();
    socket.autoComplete = false;
    const realtime = broadcasterWithBounds(source);
    const account = createHydratedAccountFixture("account-1");
    source.accounts.set(account.id, account);
    realtime.registerClient("client", socket, [account.id]);
    const first = breachUpdate(account);
    if (first.breach === undefined) throw new Error("Breach fixture is unavailable");
    const second: LiveRiskAccountUpdate = {
      ...first,
      breach: { ...first.breach, riskBreachId: "breach-2" },
    };

    realtime.publishRiskBreach(first);
    realtime.publishRiskBreach(second);
    socket.completeNext();

    expect(frames(socket)).toMatchObject([
      { type: "RISK_BREACH", riskBreachId: "breach-1" },
      { type: "RISK_BREACH", riskBreachId: "breach-2" },
    ]);
  });

  it("[account-risk lossless] preserves ACCOUNT_RISK then ACCOUNT_STATUS then RISK_BREACH publication order", () => {
    const source = new SourceStub();
    const socket = new SocketStub();
    socket.autoComplete = false;
    const realtime = broadcasterWithBounds(source);
    const account: HydratedTradingAccount = {
      ...withEquity(createHydratedAccountFixture("account-1"), "94000"),
      status: "BREACH_PROCESSING",
    };
    source.accounts.set(account.id, account);
    realtime.registerClient("client", socket, [account.id]);
    const breached = breachUpdate(account);

    realtime.publishAccountRisk(breached);
    realtime.publishAccountStatus(account.id);
    realtime.publishRiskBreach(breached);
    socket.completeNext();
    socket.completeNext();

    expect(frames(socket)).toMatchObject([
      { type: "ACCOUNT_RISK", account: { equity: "94000" } },
      { type: "ACCOUNT_STATUS", status: "BREACH_PROCESSING" },
      { type: "RISK_BREACH", riskBreachId: "breach-1" },
    ]);
  });

  it("[account-risk lossless] returns from publishAccountRisk without awaiting socket drain", () => {
    const source = new SourceStub();
    const socket = new SocketStub();
    socket.autoComplete = false;
    const realtime = broadcasterWithBounds(source);
    const account = createHydratedAccountFixture("account-1");
    source.accounts.set(account.id, account);
    realtime.registerClient("client", socket, [account.id]);

    expect(realtime.publishAccountRisk(riskUpdate(account))).toBeUndefined();
    expect(socket.callbacks).toHaveLength(1);
    expect(socket.sent).toHaveLength(1);
  });

  it("[account-risk lossless] clears reliable and lossy queues on disconnect", () => {
    const source = new SourceStub();
    const socket = new SocketStub();
    socket.autoComplete = false;
    const realtime = broadcasterWithBounds(source);
    let account = createHydratedAccountFixture("account-1");
    source.accounts.set(account.id, account);
    realtime.registerClient("client", socket, [account.id]);
    realtime.subscribe("client", ["EURUSD"]);

    account = publishEquity(realtime, source, account, "100001");
    publishEquity(realtime, source, account, "100002");
    realtime.publishQuote(quote(1n));
    expect(realtime.clientBackpressure("client")).toMatchObject({
      criticalFrames: 1,
      lossyFrames: 1,
    });

    realtime.removeClient("client");
    socket.completeNext();
    expect(realtime.clientBackpressure("client")).toBeUndefined();
    expect(socket.sent).toHaveLength(1);
  });
});
