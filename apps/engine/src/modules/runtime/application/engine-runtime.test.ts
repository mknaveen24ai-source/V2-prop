import { describe, expect, it, vi } from "vitest";
import { createLaunchSymbolRegistry, MockMarketDataProvider } from "@propfirm/providers";
import { SystemClock } from "@propfirm/shared/time";
import { EngineMarketData, QuoteStore } from "../../market-data/index.js";
import { createHydratedAccountFixture } from "../domain/engine-hot-state.fixture.js";
import type { EngineReconciliationIssue, HydratedTradingAccount } from "../domain/index.js";
import {
  EngineRuntime,
  EngineRuntimeUnavailableError,
  selectDailyBoundaryWork,
} from "./engine-runtime.js";
import type {
  EngineHydrationRepository,
  EngineMarketDataPort,
  EngineOwnershipPort,
} from "./ports.js";

class RepositoryStub implements EngineHydrationRepository {
  loadCount = 0;
  pingCount = 0;
  healthy = true;

  constructor(private readonly accounts = [createHydratedAccountFixture("account-1")]) {}

  load() {
    this.loadCount += 1;
    return Promise.resolve({ accounts: this.accounts, hydratedAt: new Date() });
  }

  ping() {
    this.pingCount += 1;
    return Promise.resolve(this.healthy);
  }
}

class OwnershipStub implements EngineOwnershipPort {
  acquired = true;
  releaseCount = 0;
  lossHandler: ((error: unknown) => void) | undefined;

  constructor(private readonly onRelease?: () => void) {}

  acquire() {
    return Promise.resolve(this.acquired);
  }

  release() {
    this.releaseCount += 1;
    this.onRelease?.();
    return Promise.resolve();
  }

  onLoss(handler: (error: unknown) => void) {
    this.lossHandler = handler;
    return () => {
      this.lossHandler = undefined;
    };
  }
}

class MarketDataStub implements EngineMarketDataPort {
  ready = false;
  readonly requiredSymbols: string[] = [];
  stopAcceptingCount = 0;
  stopCount = 0;
  stateHandler: (() => void) | undefined;

  start(requiredSymbols: readonly string[]) {
    this.requiredSymbols.splice(0, this.requiredSymbols.length, ...requiredSymbols);
    return Promise.resolve();
  }

  updateRequiredSymbols(requiredSymbols: readonly string[]) {
    this.requiredSymbols.splice(0, this.requiredSymbols.length, ...requiredSymbols);
  }

  isReady() {
    return this.ready;
  }

  reconcile() {
    return this.ready;
  }

  onStateChange(handler: () => void) {
    this.stateHandler = handler;
    return () => {
      this.stateHandler = undefined;
    };
  }

  stopAccepting() {
    this.stopAcceptingCount += 1;
  }

  stop() {
    this.stopCount += 1;
    return Promise.resolve();
  }
}

describe("Engine runtime lifecycle", () => {
  it.each([
    ["four hours after midnight", "2026-09-03T04:00:00.000Z"],
    ["48 hours offline", "2026-09-04T12:00:00.000Z"],
    ["weekend restart", "2026-09-07T04:00:00.000Z"],
    ["future daily state", "2026-09-01T12:00:00.000Z"],
  ])("never reaches READY with a silent stale account: %s", async (_name, instant) => {
    const account = { ...createHydratedAccountFixture("silent"), positions: [], pendingOrders: [] };
    const marketData = new MarketDataStub();
    marketData.ready = true;
    const runtime = new EngineRuntime(
      "risk-recovery",
      new RepositoryStub([account]),
      new OwnershipStub(),
      marketData,
      { now: () => new Date(instant) },
    );
    const readyHandler = vi.fn();
    runtime.onReady(readyHandler);
    expect(await runtime.start()).toMatchObject({
      phase: "RECONCILIATION_FAILED",
      ready: false,
      realtimeReady: false,
      reconciliationIssues: [
        {
          code: "DAILY_RISK_RECOVERY_REQUIRED",
          tradingAccountId: "silent",
          latestTradingDay: "2026-09-02",
          requiredTradingDay: instant.slice(0, 10),
        },
      ],
    });
    expect(readyHandler).not.toHaveBeenCalled();
    expect(marketData.requiredSymbols).toEqual([]);
    expect(await runtime.refreshReadiness()).toMatchObject({
      phase: "RECONCILIATION_FAILED",
      ready: false,
    });
    expect(() => runtime.executeAccountCommand("silent", () => Promise.resolve())).toThrow(
      EngineRuntimeUnavailableError,
    );
    expect(() =>
      runtime.executeReplaySafeAccountCommand("silent", () => Promise.resolve()),
    ).toThrow(EngineRuntimeUnavailableError);
    await runtime.stop();
  });

  it("blocks a funded account with stale daily risk before market-data startup", async () => {
    const account = {
      ...createHydratedAccountFixture("funded"),
      purpose: "FUNDED" as const,
      ruleSnapshot: { dailyLossPercent: "2.00000000" },
      drawdownState: {
        drawdownType: "STATIC" as const,
        highestBalance: null,
        referenceBalance: "100000",
        currentFloor: "98000",
        rulePercent: "2",
        version: 0n,
      },
    };
    const marketData = new MarketDataStub();
    marketData.ready = true;
    const runtime = new EngineRuntime(
      "funded-risk-recovery",
      new RepositoryStub([account]),
      new OwnershipStub(),
      marketData,
      { now: () => new Date("2026-09-03T04:00:00Z") },
    );
    expect(await runtime.start()).toMatchObject({ phase: "RECONCILIATION_FAILED", ready: false });
    expect(runtime.hotState?.requireAccount("funded").drawdownState).toEqual(account.drawdownState);
    await runtime.stop();
  });

  it("checks midnight again after awaited market-data startup before notifying READY", async () => {
    let instant = new Date("2026-09-02T23:59:59.999Z");
    const marketData = new MarketDataStub();
    marketData.ready = true;
    marketData.start = () => {
      instant = new Date("2026-09-03T00:00:00Z");
      return Promise.resolve();
    };
    const runtime = new EngineRuntime(
      "slow-start",
      new RepositoryStub(),
      new OwnershipStub(),
      marketData,
      { now: () => instant },
    );
    const readyHandler = vi.fn();
    runtime.onReady(readyHandler);
    expect(await runtime.start()).toMatchObject({ phase: "RECONCILIATION_FAILED", ready: false });
    expect(readyHandler).not.toHaveBeenCalled();
    expect(marketData.stopAcceptingCount).toBe(0);
    await runtime.stop();
  });

  it("revokes silent-account readiness at midnight without a tick or timer", async () => {
    let instant = new Date("2026-09-02T23:59:59.999Z");
    const marketData = new MarketDataStub();
    marketData.ready = true;
    const runtime = new EngineRuntime(
      "silent-midnight",
      new RepositoryStub(),
      new OwnershipStub(),
      marketData,
      { now: () => instant },
    );
    expect(await runtime.start()).toMatchObject({ phase: "READY", ready: true });
    instant = new Date("2026-09-03T00:00:00Z");
    expect(runtime.status()).toMatchObject({
      phase: "RECONCILIATION_FAILED",
      ready: false,
      realtimeReady: false,
    });
    expect(() =>
      runtime.executeAcceptedTickAccountCommand({}, "account-1", () => Promise.resolve()),
    ).toThrow(EngineRuntimeUnavailableError);
    await runtime.stop();
  });

  it("rechecks queued commands at execution and drains an admitted settlement on shutdown", async () => {
    let instant = new Date("2026-09-02T23:59:59.999Z");
    const ownership = new OwnershipStub();
    const marketData = new MarketDataStub();
    marketData.ready = true;
    const runtime = new EngineRuntime(
      "queued-midnight",
      new RepositoryStub(),
      ownership,
      marketData,
      { now: () => instant },
    );
    await runtime.start();
    let release = () => {};
    let entered = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const entry = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const admitted = runtime.executeAccountCommand("account-1", async () => {
      entered();
      await gate;
    });
    await entry;
    const operation = vi.fn(() => Promise.resolve());
    const queued = runtime.executeAccountCommand("account-1", operation);
    const queuedResult = expect(queued).rejects.toBeInstanceOf(EngineRuntimeUnavailableError);
    instant = new Date("2026-09-03T00:00:00Z");
    release();
    await admitted;
    await queuedResult;
    expect(operation).not.toHaveBeenCalled();
    expect(ownership.releaseCount).toBe(0);
    await runtime.stop();
    expect(ownership.releaseCount).toBe(1);
  });

  it.each(["add", "synchronize"] as const)(
    "rejects a stale newly hydrated account before %s changes hot state",
    async (operation) => {
      const marketData = new MarketDataStub();
      marketData.ready = true;
      const runtime = new EngineRuntime(
        "stale-hydration",
        new RepositoryStub(),
        new OwnershipStub(),
        marketData,
        { now: () => new Date("2026-09-02T12:00:00Z") },
      );
      await runtime.start();
      const id = operation === "add" ? "new-account" : "account-1";
      const account = { ...createHydratedAccountFixture(id, "2026-09-01"), version: 10n };
      const previous = runtime.hotState?.getAccount(id);
      await expect(
        operation === "add"
          ? runtime.addHydratedAccount(account)
          : runtime.synchronizeHydratedAccount(account),
      ).rejects.toBeInstanceOf(EngineRuntimeUnavailableError);
      expect(runtime.hotState?.getAccount(id)).toBe(previous);
      expect(runtime.status()).toMatchObject({
        phase: operation === "add" ? "READY" : "RECONCILIATION_FAILED",
        ready: operation === "add",
      });
      expect(runtime.isAccountQuarantined(id)).toBe(true);
      await runtime.stop();
    },
  );

  it("hydrates once, serves hot indexes without database reads and gates on market data", async () => {
    const repository = new RepositoryStub();
    const ownership = new OwnershipStub();
    const marketData = new MarketDataStub();
    const runtime = new EngineRuntime("engine-test", repository, ownership, marketData, {
      now: () => new Date("2026-09-02T12:00:00.000Z"),
    });

    expect(await runtime.start()).toMatchObject({
      phase: "WAITING_FOR_MARKET_DATA",
      ready: false,
      realtimeReady: true,
      accountCount: 1,
      positionCount: 1,
      pendingOrderCount: 1,
      symbolCount: 2,
    });
    expect(runtime.hotState?.requireAccount("account-1").balance).toBe("100100");
    expect(runtime.hotState?.accountIdsForSymbol("EURUSD")).toEqual(["account-1"]);
    expect(marketData.requiredSymbols).toEqual(["EURUSD", "GBPUSD"]);
    expect(repository.loadCount).toBe(1);
    expect(() =>
      runtime.executeAccountCommand("account-1", () => Promise.resolve("unsafe")),
    ).toThrowError(EngineRuntimeUnavailableError);

    marketData.ready = true;
    expect(await runtime.refreshReadiness()).toMatchObject({
      phase: "READY",
      ready: true,
      realtimeReady: true,
    });
    repository.healthy = false;
    expect(await runtime.refreshReadiness()).toMatchObject({
      phase: "READY",
      ready: false,
      realtimeReady: false,
    });
    expect(repository.loadCount).toBe(1);
  });

  it("requires a connected market provider even when there are no owned accounts", async () => {
    const marketData = new MarketDataStub();
    const runtime = new EngineRuntime(
      "engine-empty",
      new RepositoryStub([]),
      new OwnershipStub(),
      marketData,

      { now: () => new Date("2026-09-02T12:00:00.000Z") },
    );
    expect(await runtime.start()).toMatchObject({
      phase: "WAITING_FOR_MARKET_DATA",
      ready: false,
      accountCount: 0,
    });
    marketData.ready = true;
    expect(await runtime.refreshReadiness()).toMatchObject({ phase: "READY", ready: true });
  });

  it("fails closed immediately when the ownership connection is lost", async () => {
    const ownership = new OwnershipStub();
    const marketData = new MarketDataStub();
    marketData.ready = true;
    const runtime = new EngineRuntime(
      "engine-ownership-loss",
      new RepositoryStub(),
      ownership,
      marketData,

      { now: () => new Date("2026-09-02T12:00:00.000Z") },
    );
    await runtime.start();
    expect(runtime.status()).toMatchObject({ phase: "READY", ready: true });

    ownership.lossHandler?.(new Error("ownership connection lost"));

    expect(runtime.status()).toMatchObject({
      phase: "STOPPING",
      ready: false,
      realtimeReady: false,
    });
    expect(marketData.stopAcceptingCount).toBe(1);
    expect(() =>
      runtime.executeAccountCommand("account-1", () => Promise.resolve("unsafe")),
    ).toThrowError(EngineRuntimeUnavailableError);
    await runtime.stop();
  });

  it("adds a newly activated hydrated account without restarting", async () => {
    const marketData = new MarketDataStub();
    marketData.ready = true;
    const runtime = new EngineRuntime(
      "engine-lifecycle-sync",
      new RepositoryStub([]),
      new OwnershipStub(),
      marketData,

      { now: () => new Date("2026-09-02T12:00:00.000Z") },
    );
    await runtime.start();

    await expect(
      runtime.addHydratedAccount(createHydratedAccountFixture("account-new")),
    ).resolves.toBe(true);
    await expect(
      runtime.addHydratedAccount(createHydratedAccountFixture("account-new")),
    ).resolves.toBe(false);

    expect(runtime.hotState?.accountIds).toEqual(["account-new"]);
    expect(marketData.requiredSymbols).toEqual(["EURUSD", "GBPUSD"]);
    await expect(runtime.removeHydratedAccount("account-new")).resolves.toBe(true);
    await expect(runtime.removeHydratedAccount("account-new")).resolves.toBe(false);
    expect(runtime.hotState?.accountIds).toEqual([]);
    await runtime.stop();
  });

  it("replaces an account from authoritative hydration and ignores duplicate or stale versions", async () => {
    const marketData = new MarketDataStub();
    marketData.ready = true;
    const runtime = new EngineRuntime(
      "engine-account-rehydrate",
      new RepositoryStub(),
      new OwnershipStub(),
      marketData,

      { now: () => new Date("2026-09-02T12:00:00.000Z") },
    );
    await runtime.start();
    const current = runtime.hotState?.requireAccount("account-1");
    if (current === undefined) throw new Error("Fixture account is missing");
    const locked = Object.freeze({
      ...current,
      status: "LOCKED" as const,
      balance: "99500",
      equitySnapshot: "99525",
      version: current.version + 2n,
    });

    await expect(runtime.synchronizeHydratedAccount(locked)).resolves.toBe(true);
    expect(runtime.hotState?.requireAccount("account-1")).toMatchObject({
      status: "LOCKED",
      balance: "99500",
      version: locked.version,
    });
    await expect(runtime.synchronizeHydratedAccount(locked)).resolves.toBe(false);
    await expect(runtime.synchronizeHydratedAccount(current)).resolves.toBe(false);
    expect(runtime.hotState?.requireAccount("account-1").version).toBe(locked.version);
    await runtime.stop();
  });

  it("fails readiness synchronously when changed hot requirements are not market-ready", async () => {
    const marketData = new MarketDataStub();
    marketData.ready = true;
    const runtime = new EngineRuntime(
      "engine-requirements",
      new RepositoryStub(),
      new OwnershipStub(),
      marketData,

      { now: () => new Date("2026-09-02T12:00:00.000Z") },
    );
    await runtime.start();
    expect(runtime.status().ready).toBe(true);

    marketData.ready = false;
    runtime.synchronizeMarketDataRequirements();
    expect(runtime.status()).toMatchObject({ phase: "WAITING_FOR_MARKET_DATA", ready: false });
    await runtime.stop();
  });

  it("serves replay-safe serialized work while market data is unavailable but keeps new work gated", async () => {
    const marketData = new MarketDataStub();
    marketData.ready = true;
    const runtime = new EngineRuntime(
      "engine-replay-safe",
      new RepositoryStub(),
      new OwnershipStub(),
      marketData,

      { now: () => new Date("2026-09-02T12:00:00.000Z") },
    );
    await runtime.start();
    marketData.ready = false;
    runtime.synchronizeMarketDataRequirements();
    expect(runtime.status()).toMatchObject({ phase: "WAITING_FOR_MARKET_DATA", ready: false });

    await expect(
      runtime.executeReplaySafeAccountCommand("account-1", (account) =>
        Promise.resolve(account.id),
      ),
    ).resolves.toBe("account-1");
    await expect(
      runtime.executeReplaySafeAccountCommand("account-1", (_account, assertReadyForNewCommand) => {
        assertReadyForNewCommand();
        return Promise.resolve("new");
      }),
    ).rejects.toThrowError(EngineRuntimeUnavailableError);
    await runtime.stop();
  });

  it("uses the same per-account queue for normal and replay-safe commands", async () => {
    const marketData = new MarketDataStub();
    marketData.ready = true;
    const runtime = new EngineRuntime(
      "engine-shared-command-queue",
      new RepositoryStub(),
      new OwnershipStub(),
      marketData,

      { now: () => new Date("2026-09-02T12:00:00.000Z") },
    );
    await runtime.start();
    const events: string[] = [];
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const normal = runtime.executeAccountCommand("account-1", async () => {
      events.push("normal-start");
      await gate;
      events.push("normal-end");
    });
    const replay = runtime.executeReplaySafeAccountCommand("account-1", () => {
      events.push("replay-start");
      return Promise.resolve();
    });

    await Promise.resolve();
    expect(events).toEqual(["normal-start"]);
    release?.();
    await Promise.all([normal, replay]);
    expect(events).toEqual(["normal-start", "normal-end", "replay-start"]);
    await runtime.stop();
  });

  it("fails closed when ownership is held by another Engine", async () => {
    const repository = new RepositoryStub();
    const ownership = new OwnershipStub();
    ownership.acquired = false;
    const runtime = new EngineRuntime("engine-loser", repository, ownership, new MarketDataStub(), {
      now: () => new Date("2026-09-02T12:00:00.000Z"),
    });

    expect(await runtime.start()).toMatchObject({
      phase: "OWNERSHIP_UNRESOLVED",
      ready: false,
      realtimeReady: false,
    });
    expect(repository.loadCount).toBe(0);
  });

  it("fails reconciliation for missing risk state and incomplete breach recovery", async () => {
    const invalid = {
      ...createHydratedAccountFixture("account-risk"),
      status: "BREACH_PROCESSING" as const,
      dailyRiskState: null,
      drawdownState: null,
      positions: createHydratedAccountFixture("account-risk").positions.map((position) => ({
        ...position,
        requiredMargin: null,
      })),
    };
    const runtime = new EngineRuntime(
      "engine-invalid",
      new RepositoryStub([invalid]),
      new OwnershipStub(),
      new MarketDataStub(),

      { now: () => new Date("2026-09-02T12:00:00.000Z") },
    );

    const status = await runtime.start();
    expect(status).toMatchObject({
      phase: "RECONCILIATION_FAILED",
      ready: false,
      realtimeReady: false,
    });
    expect(status.reconciliationIssues.map((issue) => issue.code).sort()).toEqual([
      "BREACH_RECOVERY_REQUIRED",
      "DAILY_RISK_STATE_MISSING",
      "DRAWDOWN_STATE_MISSING",
      "POSITION_REQUIRED_MARGIN_MISSING",
    ]);
  });

  it("rejects new commands and drains an accepted command before releasing ownership", async () => {
    const events: string[] = [];
    const ownership = new OwnershipStub(() => events.push("ownership-released"));
    const marketData = new MarketDataStub();
    marketData.ready = true;
    const runtime = new EngineRuntime("engine-stop", new RepositoryStub(), ownership, marketData, {
      now: () => new Date("2026-09-02T12:00:00.000Z"),
    });
    await runtime.start();
    let finishCommand: (() => void) | undefined;
    const commandGate = new Promise<void>((resolve) => {
      finishCommand = resolve;
    });
    const command = runtime.executeAccountCommand("account-1", async () => {
      events.push("command-started");
      await commandGate;
      events.push("command-finished");
    });
    await Promise.resolve();

    events.push("stop-requested");
    const stopped = runtime.stop().then((status) => {
      events.push("stopped");
      return status;
    });
    expect(runtime.status()).toMatchObject({
      phase: "STOPPING",
      ready: false,
      realtimeReady: false,
    });
    expect(() => runtime.executeAccountCommand("account-1", () => Promise.resolve())).toThrowError(
      EngineRuntimeUnavailableError,
    );
    expect(ownership.releaseCount).toBe(0);

    finishCommand?.();
    await command;
    expect(await stopped).toMatchObject({ phase: "STOPPED", ready: false });
    expect(ownership.releaseCount).toBe(1);
    expect(marketData.stopAcceptingCount).toBeGreaterThan(0);
    expect(marketData.stopCount).toBe(1);
    expect(runtime.hotState).toBeNull();
    expect(events).toEqual([
      "command-started",
      "stop-requested",
      "command-finished",
      "ownership-released",
      "stopped",
    ]);
  });

  it("drains multiple successful and failing commands and leaves serialization reusable", async () => {
    const accounts = [
      createHydratedAccountFixture("account-1"),
      createHydratedAccountFixture("account-2"),
    ];
    const ownership = new OwnershipStub();
    const marketData = new MarketDataStub();
    marketData.ready = true;
    const runtime = new EngineRuntime(
      "engine-multiple",
      new RepositoryStub(accounts),
      ownership,
      marketData,

      { now: () => new Date("2026-09-02T12:00:00.000Z") },
    );
    await runtime.start();
    let finishFirst: (() => void) | undefined;
    let finishSecond: (() => void) | undefined;
    const firstGate = new Promise<void>((resolve) => {
      finishFirst = resolve;
    });
    const secondGate = new Promise<void>((resolve) => {
      finishSecond = resolve;
    });
    const first = runtime.executeAccountCommand("account-1", async () => {
      await firstGate;
      return "first";
    });
    const second = runtime.executeAccountCommand("account-2", async () => {
      await secondGate;
      throw new Error("command failed");
    });
    await Promise.resolve();

    const stopped = runtime.stop();
    finishFirst?.();
    await expect(first).resolves.toBe("first");
    expect(ownership.releaseCount).toBe(0);
    finishSecond?.();
    await expect(second).rejects.toThrow("command failed");
    await expect(stopped).resolves.toMatchObject({ phase: "STOPPED" });
    expect(ownership.releaseCount).toBe(1);

    await runtime.start();
    await expect(
      runtime.executeAccountCommand("account-1", () => Promise.resolve("reused")),
    ).resolves.toBe("reused");
    await runtime.stop();
  });

  it("serializes commands per account and rechecks queued work before it begins", async () => {
    const marketData = new MarketDataStub();
    marketData.ready = true;
    const runtime = new EngineRuntime(
      "engine-commands",
      new RepositoryStub(),
      new OwnershipStub(),
      marketData,

      { now: () => new Date("2026-09-02T12:00:00.000Z") },
    );
    await runtime.start();
    const events: string[] = [];
    let unblock: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      unblock = resolve;
    });

    const first = runtime.executeAccountCommand("account-1", async () => {
      events.push("first-start");
      await gate;
      events.push("first-end");
      return "first";
    });
    const second = runtime.executeAccountCommand("account-1", () => {
      events.push("second-start");
      return Promise.resolve("second");
    });
    await Promise.resolve();
    expect(events).toEqual(["first-start"]);

    const stopped = runtime.stop();
    unblock?.();
    await expect(first).resolves.toBe("first");
    await expect(second).rejects.toThrowError(EngineRuntimeUnavailableError);
    expect(events).toEqual(["first-start", "first-end"]);
    await stopped;
  });

  it("does not query the hydration repository for each accepted market tick", async () => {
    const repository = new RepositoryStub();
    const provider = new MockMarketDataProvider();
    const registry = createLaunchSymbolRegistry();
    const clock = new SystemClock();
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
    });
    const runtime = new EngineRuntime(
      "engine-no-db-per-tick",
      repository,
      new OwnershipStub(),
      marketData,

      { now: () => new Date("2026-09-02T12:00:00.000Z") },
    );
    await runtime.start();
    const receivedTimestamp = clock.now().toISOString();
    for (const [symbol, bid, ask] of [
      ["EURUSD", "1.1", "1.1001"],
      ["GBPUSD", "1.3", "1.3001"],
    ] as const) {
      await provider.emitTick({
        symbol,
        rawSymbol: symbol,
        bid,
        ask,
        providerTimestamp: receivedTimestamp,
        receivedTimestamp,
      });
    }
    await new Promise<void>((resolve) => queueMicrotask(resolve));
    await runtime.refreshReadiness();
    expect(runtime.status().ready).toBe(true);
    const pingCountBeforeNormalTick = repository.pingCount;

    await provider.emitTick({
      symbol: "EURUSD",
      rawSymbol: "EURUSD",
      bid: "1.1002",
      ask: "1.1003",
      providerTimestamp: receivedTimestamp,
      receivedTimestamp,
    });
    await new Promise<void>((resolve) => queueMicrotask(resolve));
    expect(repository.pingCount).toBe(pingCountBeforeNormalTick);
    expect(repository.loadCount).toBe(1);
    await runtime.stop();
  });

  it("[overflow recovery] rejects trading until fresh post-recovery market data restores account evidence", async () => {
    const repository = new RepositoryStub();
    const provider = new MockMarketDataProvider();
    const registry = createLaunchSymbolRegistry();
    const clock = new SystemClock();
    let activeGate: Promise<void> | undefined;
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
      maximumAcceptedTickQueue: 1,
      onAcceptedTick: async () => {
        const gate = activeGate;
        if (gate !== undefined) await gate;
      },
    });
    const runtime = new EngineRuntime(
      "engine-overflow-recovery",
      repository,
      new OwnershipStub(),
      marketData,

      { now: () => new Date("2026-09-02T12:00:00.000Z") },
    );
    await runtime.start();
    const initialTimestamp = clock.now().toISOString();
    for (const [symbol, bid, ask] of [
      ["EURUSD", "1.1", "1.1001"],
      ["GBPUSD", "1.3", "1.3001"],
    ] as const) {
      await provider.emitTick({
        symbol,
        rawSymbol: symbol,
        bid,
        ask,
        providerTimestamp: initialTimestamp,
        receivedTimestamp: initialTimestamp,
      });
    }
    await runtime.refreshReadiness();
    expect(runtime.status()).toMatchObject({ phase: "READY", ready: true });

    let release: (() => void) | undefined;
    activeGate = new Promise<void>((resolve) => (release = resolve));
    const admitted = provider.emitTick({
      symbol: "EURUSD",
      rawSymbol: "EURUSD",
      bid: "1.1002",
      ask: "1.1003",
      providerTimestamp: initialTimestamp,
      receivedTimestamp: initialTimestamp,
    });
    await Promise.resolve();
    await expect(
      provider.emitTick({
        symbol: "EURUSD",
        rawSymbol: "EURUSD",
        bid: "9",
        ask: "9.1",
        providerTimestamp: initialTimestamp,
        receivedTimestamp: initialTimestamp,
      }),
    ).rejects.toThrow("capacity 1 was exhausted");
    await expect.poll(() => runtime.status().phase).toBe("WAITING_FOR_MARKET_DATA");
    expect(() =>
      runtime.executeAccountCommand("account-1", () => Promise.resolve("unsafe")),
    ).toThrowError(EngineRuntimeUnavailableError);

    activeGate = undefined;
    release?.();
    await admitted;
    await expect.poll(() => provider.status().feedInstanceId).toBe("mock-2");
    // Shared process authority returns on the new feed, but no old-feed quote authorizes risk.
    expect(await runtime.refreshReadiness()).toMatchObject({ phase: "READY", ready: true });
    expect(() => marketData.requireTradableQuote("EURUSD")).toThrow(
      expect.objectContaining({ reason: "CURRENT_FEED_QUOTE_MISSING" }) as unknown,
    );
    expect(() => runtime.assertAccountReadyForNewExposure("account-1")).toThrow(
      expect.objectContaining({ reason: "ACCOUNT_RISK_UNAVAILABLE" }) as unknown,
    );

    const recoveredTimestamp = clock.now().toISOString();
    for (const [symbol, bid, ask] of [
      ["EURUSD", "1.2", "1.2001"],
      ["GBPUSD", "1.4", "1.4001"],
    ] as const) {
      await provider.emitTick({
        symbol,
        rawSymbol: symbol,
        bid,
        ask,
        providerTimestamp: recoveredTimestamp,
        receivedTimestamp: recoveredTimestamp,
      });
    }
    await expect.poll(() => runtime.status().ready).toBe(true);
    expect(() => runtime.assertAccountReadyForNewExposure("account-1")).not.toThrow();
    await expect(
      runtime.executeAccountCommand("account-1", (account) => Promise.resolve(account.id)),
    ).resolves.toBe("account-1");
    await runtime.stop();
  });

  it("holds ownership until accepted market-data work drains and rejects later provider events", async () => {
    const provider = new MockMarketDataProvider();
    const registry = createLaunchSymbolRegistry();
    const clock = new SystemClock();
    let acceptedCount = 0;
    let releaseTick: (() => void) | undefined;
    const tickGate = new Promise<void>((resolve) => (releaseTick = resolve));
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
      onAcceptedTick: async () => {
        acceptedCount += 1;
        if (acceptedCount > 2) await tickGate;
      },
    });
    const ownership = new OwnershipStub();
    const runtime = new EngineRuntime(
      "engine-market-drain",
      new RepositoryStub(),
      ownership,
      marketData,

      { now: () => new Date("2026-09-02T12:00:00.000Z") },
    );
    await runtime.start();
    const initialTimestamp = clock.now().toISOString();
    for (const [symbol, bid, ask] of [
      ["EURUSD", "1.1", "1.1001"],
      ["GBPUSD", "1.3", "1.3001"],
    ] as const) {
      await provider.emitTick({
        symbol,
        rawSymbol: symbol,
        bid,
        ask,
        providerTimestamp: initialTimestamp,
        receivedTimestamp: initialTimestamp,
      });
    }
    await new Promise<void>((resolve) => queueMicrotask(resolve));
    await runtime.refreshReadiness();
    expect(runtime.status().ready).toBe(true);

    const inFlightTick = provider.emitTick({
      symbol: "EURUSD",
      rawSymbol: "EURUSD",
      bid: "1.1002",
      ask: "1.1003",
      providerTimestamp: initialTimestamp,
      receivedTimestamp: initialTimestamp,
    });
    await Promise.resolve();
    const stopped = runtime.stop();
    await Promise.resolve();
    expect(ownership.releaseCount).toBe(0);
    await provider.emitTick({
      symbol: "GBPUSD",
      rawSymbol: "GBPUSD",
      bid: "1.3002",
      ask: "1.3003",
      providerTimestamp: initialTimestamp,
      receivedTimestamp: initialTimestamp,
    });
    expect(acceptedCount).toBe(3);

    releaseTick?.();
    await Promise.all([inFlightTick, stopped]);
    expect(ownership.releaseCount).toBe(1);
  });
});

describe("Phase 2 account isolation", () => {
  const instant = new Date("2026-09-02T12:00:00Z");
  function market() {
    const value = new MarketDataStub();
    value.ready = true;
    return value;
  }

  it("admits independently proven accounts and rejects every ordinary command path for an unproven account", async () => {
    const healthy = createHydratedAccountFixture("healthy");
    const bad = {
      ...createHydratedAccountFixture("unproven", "2026-09-01"),
      positions: [],
      pendingOrders: [],
    };
    const quarantine = vi.fn(() => Promise.resolve());
    const runtime = new EngineRuntime(
      "isolated",
      new RepositoryStub([healthy, bad]),
      new OwnershipStub(),
      market(),
      { now: () => instant },
      { recover: () => Promise.resolve(), quarantine },
    );
    try {
      expect(await runtime.start()).toMatchObject({
        phase: "READY",
        ready: true,
        realtimeReady: true,
      });
      expect(quarantine).toHaveBeenCalledWith(
        expect.arrayContaining([expect.objectContaining({ tradingAccountId: "unproven" })]),
      );
      expect(
        await runtime.executeAccountCommand("healthy", (account) => Promise.resolve(account.id)),
      ).toBe("healthy");
      expect(() => runtime.executeAccountCommand("unproven", () => Promise.resolve())).toThrow(
        EngineRuntimeUnavailableError,
      );
      expect(() =>
        runtime.executeReplaySafeAccountCommand("unproven", () => Promise.resolve()),
      ).toThrow(EngineRuntimeUnavailableError);
      expect(() =>
        runtime.executeAcceptedTickAccountCommand({}, "unproven", () => Promise.resolve()),
      ).toThrow(EngineRuntimeUnavailableError);
      expect(runtime.isAccountQuarantined("healthy")).toBe(false);
      expect(runtime.isAccountQuarantined("unproven")).toBe(true);
    } finally {
      await runtime.stop();
    }
  });

  it("keeps every account closed when a shared recovery or quarantine write fails", async () => {
    for (const quarantineFails of [false, true]) {
      const recover = quarantineFails
        ? () => Promise.resolve()
        : () => Promise.reject(new Error("shared DB outage"));
      const runtime = new EngineRuntime(
        "shared-failure",
        new RepositoryStub(),
        new OwnershipStub(),
        market(),
        { now: () => instant },
        { recover, quarantine: () => Promise.reject(new Error("quarantine unavailable")) },
      );
      try {
        if (quarantineFails)
          await expect(runtime.start()).rejects.toThrow("quarantine unavailable");
        else
          expect(await runtime.start()).toMatchObject({
            phase: "RECONCILIATION_FAILED",
            ready: false,
          });
        expect(() => runtime.executeAccountCommand("account-1", () => Promise.resolve())).toThrow(
          EngineRuntimeUnavailableError,
        );
      } finally {
        await runtime.stop();
      }
    }
  });

  it("allows a funded account without any daily state only with proven physical authority and the original static floor", async () => {
    const account = {
      ...createHydratedAccountFixture("funded"),
      purpose: "FUNDED" as const,
      dailyRiskState: null,
      ruleSnapshot: { dailyLossPercent: "2.00000000" },
      drawdownState: {
        drawdownType: "STATIC" as const,
        highestBalance: null,
        referenceBalance: "100000",
        currentFloor: "98000",
        rulePercent: "2",
        version: 0n,
      },
    };
    const runtime = new EngineRuntime(
      "funded-static",
      new RepositoryStub([account]),
      new OwnershipStub(),
      market(),
      { now: () => instant },
    );
    try {
      expect(await runtime.start()).toMatchObject({ ready: true });
      expect(
        await runtime.executeAccountCommand("funded", (value) =>
          Promise.resolve(value.dailyRiskState),
        ),
      ).toBeNull();
    } finally {
      await runtime.stop();
    }
  });

  it("quarantines an altered funded static floor without stopping a healthy evaluation", async () => {
    const bad = {
      ...createHydratedAccountFixture("funded"),
      purpose: "FUNDED" as const,
      dailyRiskState: null,
      drawdownState: {
        drawdownType: "STATIC" as const,
        highestBalance: null,
        referenceBalance: "110000",
        currentFloor: "107800",
        rulePercent: "2",
        version: 0n,
      },
    };
    const runtime = new EngineRuntime(
      "altered-floor",
      new RepositoryStub([bad, createHydratedAccountFixture("healthy")]),
      new OwnershipStub(),
      market(),
      { now: () => instant },
    );
    try {
      expect(await runtime.start()).toMatchObject({
        ready: true,
        reconciliationIssues: [
          expect.objectContaining({
            code: "FUNDED_STATIC_STATE_INVALID",
            tradingAccountId: "funded",
          }),
        ],
      });
      expect(() => runtime.executeAccountCommand("funded", () => Promise.resolve())).toThrow(
        EngineRuntimeUnavailableError,
      );
    } finally {
      await runtime.stop();
    }
  });

  it("rehydrates an externally claimed terminal account under account serialization", async () => {
    const accounts = [createHydratedAccountFixture("external")];
    const runtime = new EngineRuntime(
      "external-claim",
      new RepositoryStub(accounts),
      new OwnershipStub(),
      market(),
      { now: () => instant },
    );
    try {
      await runtime.start();
      accounts[0] = { ...accounts[0]!, status: "BREACH_PROCESSING", version: 9n };
      expect(await runtime.synchronizeTerminalAccount("external")).toBe(true);
      expect(runtime.hotState!.requireAccount("external")).toMatchObject({
        status: "BREACH_PROCESSING",
        version: 9n,
      });
      expect(
        await runtime.executeTerminalRecoveryAccountCommand("external", (account) =>
          Promise.resolve(account.version),
        ),
      ).toBe(9n);
    } finally {
      await runtime.stop();
    }
    await expect(runtime.synchronizeTerminalAccount("external")).rejects.toBeInstanceOf(
      EngineRuntimeUnavailableError,
    );
  });

  it("isolates a midnight gap to the affected account when a funded account has verified current physical authority", async () => {
    let now = instant;
    const funded = {
      ...createHydratedAccountFixture("funded"),
      purpose: "FUNDED" as const,
      dailyRiskState: null,
      dailyRiskAuthority: {
        startingDay: "2026-09-02",
        effectiveDay: "2026-09-03",
        status: "OPEN",
        historyIssue: null,
      },
      drawdownState: {
        drawdownType: "STATIC" as const,
        highestBalance: null,
        referenceBalance: "100000",
        currentFloor: "98000",
        rulePercent: "2",
        version: 0n,
      },
    };
    // The fixture models a funded account revalidated at the new UTC day before admission is checked.
    const accounts = [
      createHydratedAccountFixture("evaluation"),
      {
        ...funded,
        dailyRiskAuthority: { ...funded.dailyRiskAuthority, effectiveDay: "2026-09-02" },
      },
    ];
    const runtime = new EngineRuntime(
      "midnight-isolation",
      new RepositoryStub(accounts),
      new OwnershipStub(),
      market(),
      { now: () => now },
    );
    try {
      await runtime.start();
      now = new Date("2026-09-03T00:00:00Z");
      runtime.hotState!.removeAccount("funded");
      runtime.hotState!.addAccount(funded);
      expect(runtime.status()).toMatchObject({ ready: true });
      expect(runtime.isAccountQuarantined("evaluation")).toBe(true);
      expect(runtime.isAccountQuarantined("funded")).toBe(false);
    } finally {
      await runtime.stop();
    }
  });
});

it.each(["98000", "97999.99999999"])(
  "contains a funded snapshot at/below the original floor (%s) before any new trade",
  async (equity) => {
    const account = {
      ...createHydratedAccountFixture("funded-breach"),
      purpose: "FUNDED" as const,
      dailyRiskState: null,
      equitySnapshot: equity,
      floatingPnlSnapshot: equity === "98000" ? "-2100" : "-2100.00000001",
      drawdownState: {
        drawdownType: "STATIC" as const,
        highestBalance: null,
        referenceBalance: "100000",
        currentFloor: "98000",
        rulePercent: "2",
        version: 0n,
      },
    };
    const market = new MarketDataStub();
    market.ready = true;
    const runtime = new EngineRuntime(
      "restart-floor",
      new RepositoryStub([account]),
      new OwnershipStub(),
      market,
      { now: () => new Date("2026-09-02T12:00:00Z") },
    );
    try {
      const status = await runtime.start();
      expect(status.ready).toBe(false);
      expect(status.reconciliationIssues).toContainEqual({
        code: "FUNDED_STATIC_BREACH_RECONCILIATION_REQUIRED",
        tradingAccountId: "funded-breach",
      });
    } finally {
      await runtime.stop();
    }
  },
);

it("reloads quote conflict authority after an older in-flight boundary pass has completed", async () => {
  let release = () => {};
  let entered = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const entry = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let calls = 0;
  const recover = async () => {
    calls += 1;
    if (calls === 2) {
      entered();
      await gate;
    }
  };
  const market = new MarketDataStub();
  market.ready = true;
  const runtime = new EngineRuntime(
    "conflict-catchup",
    new RepositoryStub(),
    new OwnershipStub(),
    market,
    { now: () => new Date("2026-09-02T12:00:00Z") },
    { recover },
  );
  try {
    await runtime.start();
    const older = runtime.reconcileDailyBoundary();
    await entry;
    const conflict = runtime.reconcileBoundaryQuoteConflict();
    release();
    await Promise.all([older, conflict]);
    expect(calls).toBe(3);
    expect(runtime.status().ready).toBe(true);
  } finally {
    release();
    await runtime.stop();
  }
});

describe("Mandatory recovery before READY (PV-FINAL-P1-001 regressions)", () => {
  function recoveryHarness(...participants: { recover(capability: object): Promise<void> }[]) {
    let instant = new Date("2026-09-02T12:00:00.000Z");
    const marketData = new MarketDataStub();
    marketData.ready = true;
    const ownership = new OwnershipStub();
    const runtime = new EngineRuntime(
      "mandatory-recovery",
      new RepositoryStub(),
      ownership,
      marketData,
      { now: () => instant },
    );
    const loads: string[] = [];
    for (const [index, participant] of participants.entries())
      runtime.registerRecoveryParticipant({
        load: () => {
          loads.push(`participant-${index.toString()}`);
          return Promise.resolve();
        },
        recover: (capability) => participant.recover(capability),
      });
    return {
      loads,
      marketData,
      ownership,
      runtime,
      advance: (milliseconds: number) => {
        instant = new Date(instant.getTime() + milliseconds);
      },
    };
  }

  const refusal = (reason: string) =>
    expect.objectContaining({ reason, scope: "GLOBAL" }) as unknown as Error;

  it.each([
    ["protection", new Error("fatal protection drain failure")],
    ["risk", new Error("fatal risk drain failure")],
  ])("a throwing %s recovery keeps the Engine non-ready and closed", async (_name, failure) => {
    const test = recoveryHarness({ recover: () => Promise.reject(failure) });
    const observer = vi.fn();
    test.runtime.onReady(observer);

    expect(await test.runtime.start()).toMatchObject({
      phase: "RECOVERY_FAILED",
      ready: false,
      realtimeReady: false,
      recovery: "FAILED",
    });
    expect(test.runtime.recoveryStatus()).toMatchObject({
      state: "FAILED",
      failureCount: 1,
      failures: [`Error: ${failure.message}`],
    });
    expect(observer).not.toHaveBeenCalled();
    expect(() => test.runtime.executeAccountCommand("account-1", () => Promise.resolve())).toThrow(
      refusal("MANDATORY_RECOVERY_FAILED"),
    );
    expect(() =>
      test.runtime.executeReplaySafeAccountCommand("account-1", () => Promise.resolve()),
    ).toThrow(EngineRuntimeUnavailableError);
    expect(test.ownership.releaseCount).toBe(0);
    await test.runtime.stop();
  });

  it("fails when one of several mandatory participants rejects, after running the others", async () => {
    const healthy = { recover: vi.fn(() => Promise.resolve()) };
    const later = { recover: vi.fn(() => Promise.resolve()) };
    const test = recoveryHarness(
      healthy,
      { recover: () => Promise.reject(new Error("one drain failed")) },
      later,
    );
    expect(await test.runtime.start()).toMatchObject({ phase: "RECOVERY_FAILED", ready: false });
    expect(healthy.recover).toHaveBeenCalledTimes(1);
    expect(later.recover).toHaveBeenCalledTimes(1);
    await test.runtime.stop();
  });

  it("admits no ordinary command while recovery runs; only the recovery capability acts", async () => {
    let release!: () => void;
    let granted: object | undefined;
    const test = recoveryHarness({
      recover: (capability) => {
        granted = capability;
        return new Promise<void>((resolve) => (release = resolve));
      },
    });
    const starting = test.runtime.start();
    await vi.waitFor(() => expect(granted).toBeDefined());

    expect(test.runtime.status()).toMatchObject({
      phase: "RECOVERING_OBLIGATIONS",
      ready: false,
      recovery: "RUNNING",
    });
    expect(() => test.runtime.executeAccountCommand("account-1", () => Promise.resolve())).toThrow(
      refusal("RUNTIME_RECOVERING"),
    );
    expect(() =>
      test.runtime.executeAcceptedTickAccountCommand({}, "account-1", () => Promise.resolve()),
    ).toThrow(refusal("RUNTIME_RECOVERING"));
    await expect(
      test.runtime.executeAcceptedTickAccountCommand(granted, "account-1", () =>
        Promise.resolve("recovered"),
      ),
    ).resolves.toBe("recovered");

    release();
    expect(await starting).toMatchObject({ phase: "READY", ready: true, recovery: "COMPLETE" });
    // The capability dies with its pass.
    expect(() =>
      test.runtime.executeAcceptedTickAccountCommand(granted, "account-1", () => Promise.resolve()),
    ).toThrow(EngineRuntimeUnavailableError);
    await test.runtime.stop();
  });

  it("retries with backoff and never runs two passes at once, then becomes READY", async () => {
    let attempts = 0;
    let active = 0;
    let maximumActive = 0;
    const test = recoveryHarness({
      recover: async () => {
        attempts += 1;
        active += 1;
        maximumActive = Math.max(maximumActive, active);
        await new Promise<void>((resolve) => setImmediate(resolve));
        active -= 1;
        if (attempts === 1) throw new Error("transient recovery failure");
      },
    });
    expect(await test.runtime.start()).toMatchObject({ phase: "RECOVERY_FAILED" });

    // Not yet due: no retry happens.
    expect(await test.runtime.refreshReadiness()).toMatchObject({ phase: "RECOVERY_FAILED" });
    expect(attempts).toBe(1);

    test.advance(1_000);
    const results = await Promise.all([
      test.runtime.refreshReadiness(),
      test.runtime.refreshReadiness(),
      test.runtime.refreshReadiness(),
    ]);
    expect(results.map((status) => status.phase)).toEqual(["READY", "READY", "READY"]);
    expect(attempts).toBe(2);
    expect(maximumActive).toBe(1);
    expect(test.runtime.recoveryStatus()).toMatchObject({ state: "COMPLETE", failures: [] });
    await test.runtime.stop();
  });

  it("keeps a fatal invariant failure non-ready across every retry", async () => {
    const recover = vi.fn(() => Promise.reject(new RangeError("settlement invariant violated")));
    const test = recoveryHarness({ recover });
    await test.runtime.start();
    for (let retry = 0; retry < 3; retry += 1) {
      test.advance(60_000);
      expect(await test.runtime.refreshReadiness()).toMatchObject({
        phase: "RECOVERY_FAILED",
        ready: false,
      });
    }
    expect(recover).toHaveBeenCalledTimes(4);
    expect(test.runtime.recoveryStatus()).toMatchObject({
      failureCount: 4,
      failures: ["RangeError: settlement invariant violated"],
    });
    await test.runtime.stop();
  });

  it("ownership loss during recovery interrupts it without publishing READY", async () => {
    let release!: () => void;
    const test = recoveryHarness({
      recover: () => new Promise<void>((resolve) => (release = resolve)),
    });
    const observer = vi.fn();
    test.runtime.onReady(observer);
    const starting = test.runtime.start();
    await vi.waitFor(() => expect(release).toBeDefined());

    test.ownership.lossHandler?.(new Error("advisory lock connection lost"));
    release();
    expect(await starting).toMatchObject({ phase: "STOPPING", ready: false });
    expect(observer).not.toHaveBeenCalled();
    await test.runtime.stop();
  });

  it("stop during recovery waits for the pass before releasing ownership", async () => {
    let release!: () => void;
    let releasedDuringPass = false;
    const test = recoveryHarness({
      recover: () =>
        new Promise<void>((resolve) => {
          release = () => {
            releasedDuringPass = test.ownership.releaseCount > 0;
            resolve();
          };
        }),
    });
    const starting = test.runtime.start();
    await vi.waitFor(() => expect(release).toBeDefined());
    const stopping = test.runtime.stop();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(test.ownership.releaseCount).toBe(0);
    release();
    expect(await stopping).toMatchObject({ phase: "STOPPED", ready: false });
    await starting;
    expect(releasedDuringPass).toBe(false);
    expect(test.ownership.releaseCount).toBe(1);
  });

  it("a best-effort READY observer failure never changes readiness", async () => {
    const test = recoveryHarness({ recover: () => Promise.resolve() });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    test.runtime.onReady(() => {
      throw new Error("telemetry unavailable");
    });
    try {
      expect(await test.runtime.start()).toMatchObject({ phase: "READY", ready: true });
      expect(warn).toHaveBeenCalledWith(JSON.stringify({ event: "ENGINE_READY_OBSERVER_FAILED" }));
    } finally {
      warn.mockRestore();
    }
    await test.runtime.stop();
  });

  it("closes ordinary admission at once when an owner divergence is reported at run time", async () => {
    let attempts = 0;
    const test = recoveryHarness({
      recover: () => {
        attempts += 1;
        return attempts === 2 ? Promise.reject(new Error("still unowned")) : Promise.resolve();
      },
    });
    expect(await test.runtime.start()).toMatchObject({ phase: "READY" });
    test.runtime.requireMandatoryRecovery("ProtectionOwnerDivergenceError: unowned exposure");
    expect(test.runtime.status()).toMatchObject({ phase: "RECOVERY_FAILED", ready: false });
    expect(() => test.runtime.executeAccountCommand("account-1", () => Promise.resolve())).toThrow(
      refusal("MANDATORY_RECOVERY_FAILED"),
    );
    test.advance(1_000);
    expect(await test.runtime.refreshReadiness()).toMatchObject({ phase: "RECOVERY_FAILED" });
    test.advance(2_000);
    expect(await test.runtime.refreshReadiness()).toMatchObject({ phase: "READY", ready: true });
    await test.runtime.stop();
  });
});

describe("READY observers after mandatory recovery", () => {
  it("an observer that refreshes readiness cannot deadlock on the pass that published READY", async () => {
    const marketData = new MarketDataStub();
    marketData.ready = true;
    const runtime = new EngineRuntime(
      "observer-refresh",
      new RepositoryStub(),
      new OwnershipStub(),
      marketData,
      { now: () => new Date("2026-09-02T12:00:00.000Z") },
    );
    runtime.registerRecoveryParticipant({
      load: () => Promise.resolve(),
      recover: () => Promise.resolve(),
    });
    const observed: string[] = [];
    runtime.onReady(async () => {
      observed.push((await runtime.refreshReadiness()).phase);
    });
    expect(await runtime.start()).toMatchObject({ phase: "READY", ready: true });
    expect(observed).toEqual(["READY"]);
    await runtime.stop();
  });
});

describe("Phase 4 lifecycle recovery lane and synchronization (P4D 5.3)", () => {
  const instant = new Date("2026-09-02T12:00:00Z");
  type Account = ReturnType<typeof createHydratedAccountFixture>;

  class LoadAccountRepository extends RepositoryStub {
    loadAccountCount = 0;
    onLoadAccount: (() => void) | undefined;
    constructor(private readonly store: Account[]) {
      super(store);
    }
    loadAccount(accountId: string) {
      this.loadAccountCount += 1;
      this.onLoadAccount?.();
      return Promise.resolve(this.store.find((item) => item.id === accountId) ?? null);
    }
  }

  function market() {
    const value = new MarketDataStub();
    value.ready = true;
    return value;
  }

  const account = (id: string, status: Account["status"] = "ACTIVE"): Account => ({
    ...createHydratedAccountFixture(id),
    status,
  });

  async function started(
    accounts: Account[],
    options: { repository?: RepositoryStub; ownership?: OwnershipStub } = {},
  ) {
    const ownership = options.ownership ?? new OwnershipStub();
    const repository = options.repository ?? new LoadAccountRepository(accounts);
    const runtime = new EngineRuntime("lifecycle-lane", repository, ownership, market(), {
      now: () => instant,
    });
    await runtime.start();
    return { runtime, ownership, repository };
  }

  it.each([
    ["ACTIVE", true],
    ["LOCKED", true],
    ["BREACH_PROCESSING", false],
  ] as const)("RT-1 status %s admitted=%s", async (status, admitted) => {
    const { runtime } = await started([account("a")]);
    try {
      if (status !== "ACTIVE") runtime.hotState!.updateAccountStatus("a", status, 3n);
      const result = runtime.executeLifecycleRecoveryAccountCommand("a", (item) =>
        Promise.resolve(item.status),
      );
      if (admitted) await expect(result).resolves.toBe(status);
      else
        await expect(result).rejects.toMatchObject({
          name: "EngineRuntimeUnavailableError",
          reason: "ACCOUNT_RESTRICTED",
        });
    } finally {
      await runtime.stop();
    }
  });

  it("RT-2 refuses when ownership is lost", async () => {
    const { runtime, ownership } = await started([account("a")]);
    try {
      ownership.lossHandler!(new Error("lost"));
      expect(() =>
        runtime.executeLifecycleRecoveryAccountCommand("a", () => Promise.resolve(1)),
      ).toThrow(EngineRuntimeUnavailableError);
    } finally {
      await runtime.stop();
    }
  });

  it("RT-2 refuses when a breach claim is pending, and rechecks inside the lane", async () => {
    const { runtime } = await started([account("a")]);
    let pending = true;
    runtime.useAccountRiskFence({
      pendingBreachClaim: () => pending,
      newExposureRestriction: () => null,
    });
    try {
      expect(() =>
        runtime.executeLifecycleRecoveryAccountCommand("a", () => Promise.resolve(1)),
      ).toThrow(expect.objectContaining({ reason: "RISK_OBLIGATION_PENDING" }));
      pending = false;
      const operation = vi.fn(() => Promise.resolve(1));
      // A claim that appears while the command waits in the account queue is caught on entry.
      let release!: () => void;
      let entered!: () => void;
      const hasEntered = new Promise<void>((resolve) => (entered = resolve));
      const blocker = runtime.executeAccountCommand(
        "a",
        () =>
          new Promise<void>((resolve) => {
            release = resolve;
            entered();
          }),
      );
      await hasEntered;
      const lane = runtime.executeLifecycleRecoveryAccountCommand("a", operation);
      pending = true;
      release();
      await blocker;
      await expect(lane).rejects.toMatchObject({ reason: "RISK_OBLIGATION_PENDING" });
      expect(operation).not.toHaveBeenCalled();
    } finally {
      await runtime.stop();
    }
  });

  it("RT-2 refuses a quarantined account", async () => {
    const stale = {
      ...createHydratedAccountFixture("stale", "2026-09-01"),
      positions: [],
      pendingOrders: [],
    };
    const runtime = new EngineRuntime(
      "lifecycle-quarantine",
      new RepositoryStub([account("healthy"), stale]),
      new OwnershipStub(),
      market(),
      { now: () => instant },
      { recover: () => Promise.resolve(), quarantine: () => Promise.resolve() },
    );
    try {
      await runtime.start();
      expect(runtime.isAccountQuarantined("stale")).toBe(true);
      expect(() =>
        runtime.executeLifecycleRecoveryAccountCommand("stale", () => Promise.resolve(1)),
      ).toThrow(expect.objectContaining({ reason: "ACCOUNT_QUARANTINED" }));
      await expect(
        runtime.executeLifecycleRecoveryAccountCommand("healthy", () => Promise.resolve(1)),
      ).resolves.toBe(1);
    } finally {
      await runtime.stop();
    }
  });

  it("RT-3 serializes one account in order and interleaves two accounts", async () => {
    const { runtime } = await started([account("a"), account("b")]);
    const events: string[] = [];
    const gates = new Map<string, () => void>();
    const hold = (name: string) =>
      new Promise<void>((resolve) => {
        events.push(`start:${name}`);
        gates.set(name, resolve);
      });
    try {
      const first = runtime.executeLifecycleRecoveryAccountCommand("a", async () => {
        await hold("a1");
        events.push("end:a1");
      });
      const second = runtime.executeLifecycleRecoveryAccountCommand("a", async () => {
        await hold("a2");
        events.push("end:a2");
      });
      const other = runtime.executeLifecycleRecoveryAccountCommand("b", async () => {
        await hold("b1");
        events.push("end:b1");
      });
      await vi.waitFor(() => expect(events).toContain("start:b1"));
      expect(events).toEqual(["start:a1", "start:b1"]);
      gates.get("b1")!();
      await other;
      gates.get("a1")!();
      await first;
      await vi.waitFor(() => expect(events).toContain("start:a2"));
      gates.get("a2")!();
      await second;
      expect(events).toEqual(["start:a1", "start:b1", "end:b1", "end:a1", "start:a2", "end:a2"]);
    } finally {
      await runtime.stop();
    }
  });

  it("RT-4 synchronizeLifecycleAccount replaces hot state and never changes the phase", async () => {
    const accounts = [account("a")];
    const { runtime, repository } = await started(accounts);
    try {
      const phase = runtime.status().phase;
      const before = runtime.hotState!.requireAccount("a");
      accounts[0] = { ...accounts[0]!, version: 9n };
      await expect(runtime.synchronizeLifecycleAccount("a")).resolves.toBe("SYNCED");
      expect(runtime.hotState!.requireAccount("a")).toMatchObject({
        version: 9n,
      });
      expect(runtime.hotState!.requireAccount("a")).not.toBe(before);
      expect(runtime.status().phase).toBe(phase);
      expect((repository as LoadAccountRepository).loadAccountCount).toBe(1);
    } finally {
      await runtime.stop();
    }
  });

  it("RT-4 returns ABSENT for an unhydratable account and leaves hot state alone", async () => {
    const { runtime } = await started([account("a")]);
    try {
      await expect(runtime.synchronizeLifecycleAccount("ghost")).resolves.toBe("ABSENT");
      expect(runtime.hotState!.getAccount("a")).toBeDefined();
    } finally {
      await runtime.stop();
    }
  });

  it("RT-4 throws on ownership loss before the load and after the load", async () => {
    const { runtime, ownership, repository } = await started([account("a")]);
    try {
      (repository as LoadAccountRepository).onLoadAccount = () =>
        ownership.lossHandler!(new Error("lost"));
      await expect(runtime.synchronizeLifecycleAccount("a")).rejects.toBeInstanceOf(
        EngineRuntimeUnavailableError,
      );
      expect(runtime.hotState!.requireAccount("a").version).toBe(2n);
      await expect(runtime.synchronizeLifecycleAccount("a")).rejects.toBeInstanceOf(
        EngineRuntimeUnavailableError,
      );
      expect((repository as LoadAccountRepository).loadAccountCount).toBe(1);
    } finally {
      await runtime.stop();
    }
  });

  it("RT-5 falls back to load() when the repository has no loadAccount", async () => {
    const accounts = [account("a")];
    const repository = new RepositoryStub(accounts);
    const { runtime } = await started(accounts, { repository });
    try {
      const before = repository.loadCount;
      await expect(runtime.synchronizeLifecycleAccount("a")).resolves.toBe("SYNCED");
      await expect(runtime.synchronizeLifecycleAccount("ghost")).resolves.toBe("ABSENT");
      expect(repository.loadCount).toBe(before + 2);
    } finally {
      await runtime.stop();
    }
  });
});

describe("R-07 per-account reconciliation: one quarantined account never halts the Engine", () => {
  const noon = new Date("2026-09-02T12:00:00.000Z");
  // The live 2026-11-12 case: a hand-built funded account with a wrong static drawdown state.
  const invalidFunded = (id: string): HydratedTradingAccount => ({
    ...createHydratedAccountFixture(id),
    purpose: "FUNDED",
    dailyRiskState: null,
    ruleSnapshot: { dailyLossPercent: "2.00000000" },
    drawdownState: {
      drawdownType: "STATIC",
      highestBalance: null,
      referenceBalance: "110000",
      currentFloor: "107800",
      rulePercent: "2",
      version: 0n,
    },
  });
  const repairedFunded = (id: string): HydratedTradingAccount => ({
    ...invalidFunded(id),
    drawdownState: {
      drawdownType: "STATIC",
      highestBalance: null,
      referenceBalance: "100000",
      currentFloor: "98000",
      rulePercent: "2",
      version: 1n,
    },
  });

  function perAccount(accounts: readonly HydratedTradingAccount[]) {
    let now = noon;
    const durable = new Map(accounts.map((item) => [item.id, item]));
    const phases: string[] = [];
    const repository = {
      load: vi.fn(() => Promise.resolve({ accounts: [...durable.values()], hydratedAt: now })),
      loadAccount: vi.fn((accountId: string) => {
        phases.push(runtime.status().phase);
        return Promise.resolve(durable.get(accountId) ?? null);
      }),
      ping: () => Promise.resolve(true),
    };
    const recovery = {
      recover: vi.fn(() => Promise.resolve()),
      quarantine: vi.fn<(issues: readonly EngineReconciliationIssue[]) => Promise<void>>(() =>
        Promise.resolve(),
      ),
      recoverAccount: vi.fn<(accountId: string) => Promise<void>>(() => {
        phases.push(runtime.status().phase);
        return Promise.resolve();
      }),
    };
    // One executable symbol, so readiness reports admission from accounts alone.
    const marketData = Object.assign(new MarketDataStub(), {
      availability: () => ({
        configuredSymbols: 1,
        executableSymbols: 1,
        unavailableRequiredSymbols: [] as string[],
      }),
    });
    marketData.ready = true;
    const runtime = new EngineRuntime(
      "per-account",
      repository,
      new OwnershipStub(),
      marketData,
      { now: () => now },
      recovery,
    );
    const decision = () => {
      const status = runtime.status();
      return selectDailyBoundaryWork({
        now,
        phase: status.phase,
        issueCount: status.reconciliationIssues.length,
        lastFullPassDay: runtime.lastFullPassDay,
      });
    };
    return {
      runtime,
      durable,
      repository,
      recovery,
      marketData,
      phases,
      decision,
      setNow: (value: Date) => {
        now = value;
      },
    };
  }

  const quarantinedRefusal = expect.objectContaining({
    reason: "ACCOUNT_QUARANTINED",
    scope: "ACCOUNT",
  }) as unknown as Error;

  it("T1 midday READY with one issue selects the per-account pass, not the full pass", () => {
    expect(
      selectDailyBoundaryWork({
        now: noon,
        phase: "READY",
        issueCount: 1,
        lastFullPassDay: "2026-09-02",
      }),
    ).toBe("ACCOUNTS");
    expect(
      selectDailyBoundaryWork({
        now: noon,
        phase: "WAITING_FOR_MARKET_DATA",
        issueCount: 3,
        lastFullPassDay: "2026-09-02",
      }),
    ).toBe("ACCOUNTS");
  });

  it.each([
    ["inside 120 s before 00:00 UTC", "2026-09-02T23:58:30.000Z", "READY", 0, "2026-09-02", "FULL"],
    [
      "exactly 120 s before 00:00 UTC",
      "2026-09-02T23:58:00.000Z",
      "READY",
      1,
      "2026-09-02",
      "FULL",
    ],
    [
      "on RECONCILIATION_FAILED",
      "2026-09-02T12:00:00.000Z",
      "RECONCILIATION_FAILED",
      1,
      "2026-09-02",
      "FULL",
    ],
    ["first tick after midnight", "2026-09-03T00:00:05.000Z", "READY", 0, "2026-09-02", "FULL"],
    [
      "READY after a full pass was invalidated",
      "2026-09-02T12:00:00.000Z",
      "READY",
      1,
      undefined,
      "FULL",
    ],
    ["midday without issues", "2026-09-02T12:00:00.000Z", "READY", 0, "2026-09-02", "NONE"],
    [
      "121 s before 00:00 UTC without issues",
      "2026-09-02T23:57:59.000Z",
      "READY",
      0,
      "2026-09-02",
      "NONE",
    ],
    [
      "RECOVERY_FAILED with an issue",
      "2026-09-02T12:00:00.000Z",
      "RECOVERY_FAILED",
      1,
      "2026-09-02",
      "NONE",
    ],
    [
      "startup still owns its first pass",
      "2026-09-02T12:00:00.000Z",
      "HYDRATING",
      0,
      undefined,
      "NONE",
    ],
    [
      "startup reconciling its first pass",
      "2026-09-02T12:00:00.000Z",
      "RECONCILING",
      1,
      undefined,
      "NONE",
    ],
  ] as const)(
    "T2 %s (%s, %s, %i issues, last full pass %s) selects %s",
    (_name, instant, phase, issueCount, lastFullPassDay, expected) => {
      expect(
        selectDailyBoundaryWork({ now: new Date(instant), phase, issueCount, lastFullPassDay }),
      ).toBe(expected);
    },
  );

  it("T2 a successful start records today's full pass, so midday with an issue is ACCOUNTS", async () => {
    const test = perAccount([createHydratedAccountFixture("healthy"), invalidFunded("funded")]);
    try {
      await test.runtime.start();
      expect(test.runtime.lastFullPassDay).toBe("2026-09-02");
      expect(test.decision()).toBe("ACCOUNTS");
      test.setNow(new Date("2026-09-03T00:00:05.000Z"));
      expect(test.decision()).toBe("FULL");
    } finally {
      await test.runtime.stop();
    }
  });

  it("T3 the per-account pass keeps READY, never runs the full pass and leaves healthy accounts trading", async () => {
    const test = perAccount([createHydratedAccountFixture("healthy"), invalidFunded("funded")]);
    let release!: () => void;
    test.recovery.recoverAccount.mockImplementationOnce(
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    try {
      expect(await test.runtime.start()).toMatchObject({ phase: "READY", ready: true });
      expect(test.recovery.recover).toHaveBeenCalledTimes(1);
      const loadsAfterStart = test.repository.load.mock.calls.length;
      const pass = test.runtime.reconcileAccountIssues();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(test.recovery.recoverAccount).toHaveBeenCalledWith("funded");
      expect(test.runtime.status()).toMatchObject({ phase: "READY", ready: true });
      await expect(
        test.runtime.executeAccountCommand("healthy", () => Promise.resolve("accepted")),
      ).resolves.toBe("accepted");
      expect(() =>
        test.runtime.executeAccountCommand("funded", () => Promise.resolve("accepted")),
      ).toThrow(quarantinedRefusal);
      release();
      await pass;
      expect(test.recovery.recover).toHaveBeenCalledTimes(1);
      expect(test.repository.load).toHaveBeenCalledTimes(loadsAfterStart);
      expect(test.recovery.recoverAccount.mock.calls).toEqual([["funded"]]);
      expect(test.repository.loadAccount.mock.calls).toEqual([["funded"]]);
      expect(test.runtime.status().phase).toBe("READY");
    } finally {
      release?.();
      await test.runtime.stop();
    }
  });

  it("T4 a still-bad account stays refused and quarantined again while readiness stays PARTIAL", async () => {
    const test = perAccount([createHydratedAccountFixture("healthy"), invalidFunded("funded")]);
    try {
      await test.runtime.start();
      test.recovery.quarantine.mockClear();
      await test.runtime.reconcileAccountIssues();
      expect(test.recovery.quarantine).toHaveBeenCalledWith([
        expect.objectContaining({
          code: "FUNDED_STATIC_STATE_INVALID",
          tradingAccountId: "funded",
        }),
      ]);
      expect(test.runtime.status()).toMatchObject({
        phase: "READY",
        ready: true,
        reconciliationIssues: [
          expect.objectContaining({
            code: "FUNDED_STATIC_STATE_INVALID",
            tradingAccountId: "funded",
          }),
        ],
      });
      expect(() => test.runtime.executeAccountCommand("funded", () => Promise.resolve())).toThrow(
        quarantinedRefusal,
      );
      expect(test.runtime.readiness()).toMatchObject({
        serviceReady: true,
        quarantinedAccounts: 1,
        tradingAdmission: "PARTIAL",
      });
      expect(test.decision()).toBe("ACCOUNTS");
    } finally {
      await test.runtime.stop();
    }
  });

  it("T5 a repaired account clears and trades without the phase ever visiting RECONCILING", async () => {
    const test = perAccount([createHydratedAccountFixture("healthy"), invalidFunded("funded")]);
    try {
      await test.runtime.start();
      test.phases.length = 0;
      test.recovery.quarantine.mockClear();
      test.durable.set("funded", repairedFunded("funded"));
      await test.runtime.reconcileAccountIssues();
      expect(test.phases).toEqual(["READY", "READY"]);
      expect(test.recovery.quarantine).not.toHaveBeenCalled();
      expect(test.runtime.isAccountQuarantined("funded")).toBe(false);
      expect(test.runtime.status()).toMatchObject({
        phase: "READY",
        ready: true,
        reconciliationIssues: [],
      });
      expect(test.runtime.hotState!.requireAccount("funded").drawdownState).toMatchObject({
        referenceBalance: "100000",
        currentFloor: "98000",
      });
      await expect(
        test.runtime.executeAccountCommand("funded", (account) => Promise.resolve(account.id)),
      ).resolves.toBe("funded");
      expect(test.runtime.readiness()).toMatchObject({
        quarantinedAccounts: 0,
        tradingAdmission: "AVAILABLE",
      });
      expect(test.decision()).toBe("NONE");
      expect(test.recovery.recover).toHaveBeenCalledTimes(1);
    } finally {
      await test.runtime.stop();
    }
  });

  it("T6 a recover or load failure keeps only that account quarantined", async () => {
    const test = perAccount([
      createHydratedAccountFixture("healthy"),
      invalidFunded("recover-fails"),
      invalidFunded("load-fails"),
      invalidFunded("repaired"),
    ]);
    try {
      await test.runtime.start();
      for (const id of ["recover-fails", "load-fails", "repaired"])
        test.durable.set(id, repairedFunded(id));
      test.recovery.recoverAccount.mockImplementation((accountId: string) =>
        accountId === "recover-fails"
          ? Promise.reject(new Error("boundary transaction failed"))
          : Promise.resolve(),
      );
      const load = test.repository.loadAccount.getMockImplementation()!;
      test.repository.loadAccount.mockImplementation((accountId: string) =>
        accountId === "load-fails" ? Promise.reject(new Error("load failed")) : load(accountId),
      );
      await test.runtime.reconcileAccountIssues();
      expect(test.runtime.isAccountQuarantined("recover-fails")).toBe(true);
      expect(test.runtime.isAccountQuarantined("load-fails")).toBe(true);
      expect(test.runtime.isAccountQuarantined("repaired")).toBe(false);
      expect(test.runtime.isAccountQuarantined("healthy")).toBe(false);
      expect(test.runtime.status()).toMatchObject({ phase: "READY", ready: true });
      expect(test.decision()).toBe("ACCOUNTS");
    } finally {
      await test.runtime.stop();
    }
  });

  it("T6 a failed quarantine write fails closed: the next decision is FULL", async () => {
    const test = perAccount([createHydratedAccountFixture("healthy"), invalidFunded("funded")]);
    try {
      await test.runtime.start();
      test.recovery.quarantine.mockRejectedValueOnce(new Error("quarantine unavailable"));
      await expect(test.runtime.reconcileAccountIssues()).rejects.toThrow("quarantine unavailable");
      expect(test.runtime.isAccountQuarantined("funded")).toBe(true);
      expect(test.runtime.status().phase).toBe("READY");
      expect(test.decision()).toBe("FULL");
      // The full pass then re-establishes today's evidence and the per-account cadence resumes.
      await test.runtime.reconcileDailyBoundary();
      expect(test.runtime.lastFullPassDay).toBe("2026-09-02");
      expect(test.decision()).toBe("ACCOUNTS");
    } finally {
      await test.runtime.stop();
    }
  });

  it("T7 is a no-op on RECONCILIATION_FAILED", async () => {
    const test = perAccount([invalidFunded("funded")]);
    try {
      expect(await test.runtime.start()).toMatchObject({ phase: "RECONCILIATION_FAILED" });
      test.durable.set("funded", repairedFunded("funded"));
      await test.runtime.reconcileAccountIssues();
      expect(test.recovery.recoverAccount).not.toHaveBeenCalled();
      expect(test.repository.loadAccount).not.toHaveBeenCalled();
      expect(test.runtime.status().phase).toBe("RECONCILIATION_FAILED");
      expect(test.decision()).toBe("FULL");
    } finally {
      await test.runtime.stop();
    }
  });

  it("T6 a failed full pass trusts no full pass for today", async () => {
    const test = perAccount([createHydratedAccountFixture("healthy"), invalidFunded("funded")]);
    try {
      await test.runtime.start();
      test.recovery.recover.mockRejectedValueOnce(new Error("shared DB outage"));
      await expect(test.runtime.reconcileDailyBoundary()).rejects.toThrow("shared DB outage");
      expect(test.runtime.status().phase).toBe("RECONCILIATION_FAILED");
      expect(test.runtime.lastFullPassDay).toBeUndefined();
      expect(test.decision()).toBe("FULL");
    } finally {
      await test.runtime.stop();
    }
  });

  it("T7 is a no-op after a failed batch until a full pass succeeds", async () => {
    const test = perAccount([createHydratedAccountFixture("healthy"), invalidFunded("funded")]);
    try {
      await test.runtime.start();
      test.recovery.quarantine.mockRejectedValueOnce(new Error("quarantine unavailable"));
      await expect(test.runtime.reconcileAccountIssues()).rejects.toThrow();
      expect(test.recovery.recoverAccount).toHaveBeenCalledTimes(1);
      await test.runtime.reconcileAccountIssues();
      expect(test.recovery.recoverAccount).toHaveBeenCalledTimes(1);
      expect(test.runtime.isAccountQuarantined("funded")).toBe(true);
    } finally {
      await test.runtime.stop();
    }
  });

  it("T7 single-flight: a second call joins the running per-account pass", async () => {
    const test = perAccount([createHydratedAccountFixture("healthy"), invalidFunded("funded")]);
    let release!: () => void;
    test.recovery.recoverAccount.mockImplementationOnce(
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    try {
      await test.runtime.start();
      const first = test.runtime.reconcileAccountIssues();
      const second = test.runtime.reconcileAccountIssues();
      await new Promise<void>((resolve) => setImmediate(resolve));
      release();
      await Promise.all([first, second]);
      expect(test.recovery.recoverAccount).toHaveBeenCalledTimes(1);
    } finally {
      release?.();
      await test.runtime.stop();
    }
  });

  it("T7 a full pass waits for a running per-account re-check and discards its overtaken result", async () => {
    const test = perAccount([createHydratedAccountFixture("healthy"), invalidFunded("funded")]);
    let releaseAccount!: () => void;
    let releaseFull!: () => void;
    try {
      await test.runtime.start();
      test.recovery.quarantine.mockClear();
      test.recovery.recoverAccount.mockImplementationOnce(
        () => new Promise<void>((resolve) => (releaseAccount = resolve)),
      );
      test.recovery.recover.mockImplementationOnce(
        () => new Promise<void>((resolve) => (releaseFull = resolve)),
      );
      test.durable.set("funded", repairedFunded("funded"));
      const perAccountPass = test.runtime.reconcileAccountIssues();
      await new Promise<void>((resolve) => setImmediate(resolve));
      const full = test.runtime.reconcileDailyBoundary();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(test.runtime.status().phase).toBe("RECONCILING");
      // The full pass has not started its recovery while the account re-check still runs.
      expect(test.recovery.recover).toHaveBeenCalledTimes(1);
      releaseAccount();
      await perAccountPass;
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(test.recovery.recover).toHaveBeenCalledTimes(2);
      // A per-account pass never starts beside a running full pass.
      await test.runtime.reconcileAccountIssues();
      expect(test.recovery.recoverAccount).toHaveBeenCalledTimes(1);
      // The overtaken per-account result was discarded: nothing applied, nothing written.
      expect(test.repository.loadAccount).not.toHaveBeenCalled();
      expect(test.recovery.quarantine).not.toHaveBeenCalled();
      expect(test.runtime.isAccountQuarantined("funded")).toBe(true);
      releaseFull();
      await full;
      expect(test.runtime.status()).toMatchObject({ phase: "READY", reconciliationIssues: [] });
    } finally {
      releaseAccount?.();
      releaseFull?.();
      await test.runtime.stop();
    }
  });

  it("T7 bounds each pass to 16 accounts and rotates round-robin", async () => {
    const bad = Array.from({ length: 20 }, (_, index) =>
      invalidFunded(`bad-${index.toString().padStart(2, "0")}`),
    );
    const test = perAccount([createHydratedAccountFixture("healthy"), ...bad]);
    try {
      await test.runtime.start();
      await test.runtime.reconcileAccountIssues();
      const first = test.recovery.recoverAccount.mock.calls.map(([id]) => id);
      expect(first).toEqual(bad.slice(0, 16).map((item) => item.id));
      test.recovery.recoverAccount.mockClear();
      await test.runtime.reconcileAccountIssues();
      const second = test.recovery.recoverAccount.mock.calls.map(([id]) => id);
      expect(second).toEqual([...bad.slice(16), ...bad.slice(0, 12)].map((item) => item.id));
      expect(test.runtime.status().phase).toBe("READY");
    } finally {
      await test.runtime.stop();
    }
  });

  it("T8 a quarantined BREACH_PROCESSING account keeps terminal reduction through the re-check", async () => {
    const breach: HydratedTradingAccount = {
      ...createHydratedAccountFixture("breach"),
      status: "BREACH_PROCESSING",
    };
    const test = perAccount([createHydratedAccountFixture("healthy"), breach]);
    let release!: () => void;
    test.recovery.recoverAccount.mockImplementationOnce(
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    try {
      expect(await test.runtime.start()).toMatchObject({ phase: "READY" });
      expect(test.runtime.isAccountQuarantined("breach")).toBe(true);
      const pass = test.runtime.reconcileAccountIssues();
      await new Promise<void>((resolve) => setImmediate(resolve));
      // Terminal reduction queues behind the re-check in the same account lane; it is never refused.
      const reduction = test.runtime.executeTerminalRecoveryAccountCommand("breach", (account) =>
        Promise.resolve(account.status),
      );
      release();
      await pass;
      await expect(reduction).resolves.toBe("BREACH_PROCESSING");
      expect(test.runtime.isAccountQuarantined("breach")).toBe(true);
      expect(test.marketData.requiredSymbols).toContain("EURUSD");
      await expect(
        test.runtime.executeTerminalRecoveryAccountCommand("breach", (account) =>
          Promise.resolve(account.id),
        ),
      ).resolves.toBe("breach");
      expect(test.runtime.status().phase).toBe("READY");
    } finally {
      release?.();
      await test.runtime.stop();
    }
  });

  it("T6 a clean reload whose symbols market data rejects is never released and asks for FULL", async () => {
    const test = perAccount([createHydratedAccountFixture("healthy"), invalidFunded("funded")]);
    try {
      await test.runtime.start();
      test.durable.set("funded", repairedFunded("funded"));
      const quarantinedWhileValidating: boolean[] = [];
      test.marketData.updateRequiredSymbols = () => {
        quarantinedWhileValidating.push(test.runtime.isAccountQuarantined("funded"));
        throw new Error("Unknown required market-data symbol: XAUUSD");
      };
      await expect(test.runtime.reconcileAccountIssues()).rejects.toThrow(
        "Unknown required market-data symbol",
      );
      // Still refused while market data validated the requirements, and refused afterwards.
      expect(quarantinedWhileValidating).toEqual([true]);
      expect(test.runtime.status()).toMatchObject({
        phase: "READY",
        reconciliationIssues: [
          {
            code: "ACCOUNT_SNAPSHOT_INCONSISTENT",
            tradingAccountId: "funded",
            reason: "MARKET_DATA_REQUIREMENT_REJECTED",
          },
        ],
      });
      expect(() => test.runtime.executeAccountCommand("funded", () => Promise.resolve())).toThrow(
        quarantinedRefusal,
      );
      expect(test.decision()).toBe("FULL");
    } finally {
      await test.runtime.stop();
    }
  });

  it("T4 an unchanged still-bad account is not re-written; a changed issue writes again", async () => {
    const test = perAccount([createHydratedAccountFixture("healthy"), invalidFunded("funded")]);
    try {
      await test.runtime.start();
      test.recovery.quarantine.mockClear();
      await test.runtime.reconcileAccountIssues();
      await test.runtime.reconcileAccountIssues();
      expect(test.recovery.quarantine).toHaveBeenCalledTimes(1);
      expect(test.runtime.isAccountQuarantined("funded")).toBe(true);
      test.durable.set("funded", { ...invalidFunded("funded"), drawdownState: null });
      await test.runtime.reconcileAccountIssues();
      expect(test.recovery.quarantine).toHaveBeenCalledTimes(2);
      expect(test.recovery.quarantine).toHaveBeenLastCalledWith([
        expect.objectContaining({ code: "DRAWDOWN_STATE_MISSING", tradingAccountId: "funded" }),
      ]);
      await test.runtime.reconcileAccountIssues();
      expect(test.recovery.quarantine).toHaveBeenCalledTimes(2);
      // A full pass forgets what the per-account pass wrote, so the next re-check writes again.
      await test.runtime.reconcileDailyBoundary();
      test.recovery.quarantine.mockClear();
      await test.runtime.reconcileAccountIssues();
      expect(test.recovery.quarantine).toHaveBeenCalledTimes(1);
      expect(test.runtime.status().phase).toBe("READY");
    } finally {
      await test.runtime.stop();
    }
  });

  it("T4 a quarantine write overtaken by a full pass is not remembered, so the next re-check writes again", async () => {
    const test = perAccount([createHydratedAccountFixture("healthy"), invalidFunded("funded")]);
    let release!: () => void;
    try {
      await test.runtime.start();
      test.recovery.quarantine.mockClear();
      test.recovery.quarantine.mockImplementationOnce(
        () => new Promise<void>((resolve) => (release = resolve)),
      );
      const perAccountPass = test.runtime.reconcileAccountIssues();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(test.recovery.quarantine).toHaveBeenCalledTimes(1);
      // The full pass starts while the per-account write is still in flight.
      const full = test.runtime.reconcileDailyBoundary();
      await new Promise<void>((resolve) => setImmediate(resolve));
      release();
      await Promise.all([perAccountPass, full]);
      expect(test.runtime.status().phase).toBe("READY");
      test.recovery.quarantine.mockClear();
      await test.runtime.reconcileAccountIssues();
      expect(test.recovery.quarantine).toHaveBeenCalledTimes(1);
      expect(test.recovery.quarantine).toHaveBeenCalledWith([
        expect.objectContaining({
          code: "FUNDED_STATIC_STATE_INVALID",
          tradingAccountId: "funded",
        }),
      ]);
    } finally {
      release?.();
      await test.runtime.stop();
    }
  });

  it("T7 starts no account re-check inside the pre-midnight window and stops a batch that reaches it", async () => {
    const bad = ["bad-a", "bad-b", "bad-c"].map((id) => invalidFunded(id));
    const test = perAccount([createHydratedAccountFixture("healthy"), ...bad]);
    try {
      await test.runtime.start();
      test.setNow(new Date("2026-09-02T23:58:10.000Z"));
      await test.runtime.reconcileAccountIssues();
      expect(test.recovery.recoverAccount).not.toHaveBeenCalled();
      expect(test.decision()).toBe("FULL");
      // A batch started before the window finishes the account it is on and starts no other.
      test.setNow(new Date("2026-09-02T23:57:00.000Z"));
      expect(test.decision()).toBe("ACCOUNTS");
      test.recovery.recoverAccount.mockImplementationOnce(() => {
        test.setNow(new Date("2026-09-02T23:58:10.000Z"));
        return Promise.resolve();
      });
      await test.runtime.reconcileAccountIssues();
      expect(test.recovery.recoverAccount.mock.calls).toEqual([["bad-a"]]);
      expect(test.decision()).toBe("FULL");
      expect(test.runtime.status().phase).toBe("READY");
    } finally {
      await test.runtime.stop();
    }
  });

  it("T8 drops an account the database no longer gives to the Engine", async () => {
    const test = perAccount([createHydratedAccountFixture("healthy"), invalidFunded("funded")]);
    try {
      await test.runtime.start();
      test.durable.delete("funded");
      await test.runtime.reconcileAccountIssues();
      expect(test.runtime.hotState!.getAccount("funded")).toBeUndefined();
      expect(test.runtime.status()).toMatchObject({ phase: "READY", reconciliationIssues: [] });
    } finally {
      await test.runtime.stop();
    }
  });
});

describe("PF-03 a symbol market data rejects quarantines only that account", () => {
  const noon = new Date("2026-09-02T12:00:00.000Z");
  const REJECTED = "XAGUSD";
  const withRejectedOrder = (id: string): HydratedTradingAccount => {
    const account = createHydratedAccountFixture(id);
    return {
      ...account,
      pendingOrders: [{ ...account.pendingOrders[0]!, symbol: REJECTED }],
    };
  };
  const rejectionIssue = (id: string) => ({
    code: "ACCOUNT_SNAPSHOT_INCONSISTENT",
    tradingAccountId: id,
    reason: "MARKET_DATA_REQUIREMENT_REJECTED",
  });

  /** Market data that, like EngineMarketData, throws on a requirement its registry rejects. */
  function rejecting(accounts: readonly HydratedTradingAccount[]) {
    const durable = new Map(accounts.map((item) => [item.id, item]));
    const repository = {
      load: vi.fn(() => Promise.resolve({ accounts: [...durable.values()], hydratedAt: noon })),
      loadAccount: vi.fn((accountId: string) => Promise.resolve(durable.get(accountId) ?? null)),
      ping: () => Promise.resolve(true),
    };
    const recovery = {
      recover: vi.fn(() => Promise.resolve()),
      quarantine: vi.fn<(issues: readonly EngineReconciliationIssue[]) => Promise<void>>(() =>
        Promise.resolve(),
      ),
      recoverAccount: vi.fn<(accountId: string) => Promise<void>>(() => Promise.resolve()),
    };
    const marketData = Object.assign(new MarketDataStub(), {
      acceptsRequiredSymbol: (symbol: string) => symbol !== REJECTED,
      updateRequiredSymbols(this: MarketDataStub, symbols: readonly string[]) {
        if (symbols.includes(REJECTED))
          throw new Error(`Unknown required market-data symbol: ${REJECTED}`);
        this.requiredSymbols.splice(0, this.requiredSymbols.length, ...symbols);
      },
      availability: () => ({
        configuredSymbols: 1,
        executableSymbols: 1,
        unavailableRequiredSymbols: [] as string[],
      }),
    });
    marketData.ready = true;
    const runtime = new EngineRuntime(
      "pf-03",
      repository,
      new OwnershipStub(),
      marketData,
      { now: () => noon },
      recovery,
    );
    const decision = () => {
      const status = runtime.status();
      return selectDailyBoundaryWork({
        now: noon,
        phase: status.phase,
        issueCount: status.reconciliationIssues.length,
        lastFullPassDay: runtime.lastFullPassDay,
      });
    };
    return { runtime, durable, recovery, marketData, decision };
  }

  it("PF03-1 start quarantines the account with the rejected symbol and serves the others", async () => {
    const test = rejecting([createHydratedAccountFixture("healthy"), withRejectedOrder("bad")]);
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await expect(test.runtime.start()).resolves.toMatchObject({ phase: "READY" });
      expect(test.runtime.status().reconciliationIssues).toEqual([rejectionIssue("bad")]);
      expect(test.recovery.quarantine).toHaveBeenCalledWith([rejectionIssue("bad")]);
      expect(test.runtime.isAccountQuarantined("bad")).toBe(true);
      expect(test.runtime.isAccountQuarantined("healthy")).toBe(false);
      expect(test.marketData.requiredSymbols).toEqual(["EURUSD", "GBPUSD"]);
      expect(test.runtime.lastFullPassDay).toBe("2026-09-02");
      // Visible in diagnostics with the rejected symbol.
      expect(errors.mock.calls.map(([line]) => String(line)).join("\n")).toContain(
        `"event":"ENGINE_MARKET_DATA_REQUIREMENT_REJECTED","tradingAccountId":"bad","accountStatus":"ACTIVE","rejectedSymbols":["${REJECTED}"]`,
      );
    } finally {
      errors.mockRestore();
      await test.runtime.stop();
    }
  });

  it("PF03-2 the UTC full pass completes; the Engine is not RECONCILIATION_FAILED", async () => {
    const test = rejecting([createHydratedAccountFixture("healthy")]);
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await test.runtime.start();
      test.durable.set("bad", withRejectedOrder("bad"));
      test.recovery.quarantine.mockClear();
      await expect(test.runtime.reconcileDailyBoundary()).resolves.toMatchObject({
        phase: "READY",
      });
      expect(test.runtime.status().reconciliationIssues).toEqual([rejectionIssue("bad")]);
      expect(test.recovery.quarantine).toHaveBeenCalledTimes(1);
      expect(test.recovery.quarantine).toHaveBeenCalledWith([rejectionIssue("bad")]);
      expect(test.marketData.requiredSymbols).not.toContain(REJECTED);
      expect(test.runtime.lastFullPassDay).toBe("2026-09-02");
      expect(test.decision()).toBe("ACCOUNTS");
    } finally {
      errors.mockRestore();
      await test.runtime.stop();
    }
  });

  it("PF03-3 the per-account re-check keeps it quarantined without forcing a full pass", async () => {
    const test = rejecting([createHydratedAccountFixture("healthy"), withRejectedOrder("bad")]);
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await test.runtime.start();
      test.recovery.quarantine.mockClear();
      await expect(test.runtime.reconcileAccountIssues()).resolves.toBeUndefined();
      expect(test.recovery.recoverAccount).toHaveBeenCalledWith("bad");
      expect(test.runtime.isAccountQuarantined("bad")).toBe(true);
      expect(test.runtime.status()).toMatchObject({
        phase: "READY",
        reconciliationIssues: [rejectionIssue("bad")],
      });
      // As R-07 T4: the first re-check after a full pass writes once, an unchanged one never again.
      expect(test.recovery.quarantine).toHaveBeenCalledTimes(1);
      expect(test.recovery.quarantine).toHaveBeenCalledWith([rejectionIssue("bad")]);
      await test.runtime.reconcileAccountIssues();
      expect(test.recovery.quarantine).toHaveBeenCalledTimes(1);
      expect(test.runtime.isAccountQuarantined("bad")).toBe(true);
      expect(test.runtime.lastFullPassDay).toBe("2026-09-02");
      expect(test.decision()).toBe("ACCOUNTS");
    } finally {
      errors.mockRestore();
      await test.runtime.stop();
    }
  });

  it("PF03-4 a repaired account is released by the re-check once market data accepts it", async () => {
    const test = rejecting([createHydratedAccountFixture("healthy"), withRejectedOrder("bad")]);
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await test.runtime.start();
      test.durable.set("bad", createHydratedAccountFixture("bad"));
      await test.runtime.reconcileAccountIssues();
      expect(test.runtime.isAccountQuarantined("bad")).toBe(false);
      expect(test.runtime.status().reconciliationIssues).toEqual([]);
    } finally {
      errors.mockRestore();
      await test.runtime.stop();
    }
  });

  it("PF03-5 a BREACH_PROCESSING account keeps its other quotes, stays quarantined and is reported", async () => {
    const breach: HydratedTradingAccount = {
      ...withRejectedOrder("breach"),
      status: "BREACH_PROCESSING",
    };
    const test = rejecting([createHydratedAccountFixture("healthy"), breach]);
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await expect(test.runtime.start()).resolves.toMatchObject({ phase: "READY" });
      expect(test.runtime.isAccountQuarantined("breach")).toBe(true);
      expect(test.runtime.status().reconciliationIssues).toContainEqual(rejectionIssue("breach"));
      // Terminal reduction keeps the quotes market data can serve; the rejected one is never required.
      expect(test.marketData.requiredSymbols).toContain("EURUSD");
      expect(test.marketData.requiredSymbols).not.toContain(REJECTED);
      expect(errors.mock.calls.map(([line]) => String(line)).join("\n")).toContain(
        `"tradingAccountId":"breach","accountStatus":"BREACH_PROCESSING"`,
      );
    } finally {
      errors.mockRestore();
      await test.runtime.stop();
    }
  });

  it("PF03-6 only rejected accounts: no independent account, so RECONCILIATION_FAILED as before", async () => {
    const test = rejecting([withRejectedOrder("bad")]);
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await expect(test.runtime.start()).resolves.toMatchObject({
        phase: "RECONCILIATION_FAILED",
      });
      expect(test.runtime.status().reconciliationIssues).toEqual([rejectionIssue("bad")]);
    } finally {
      errors.mockRestore();
      await test.runtime.stop();
    }
  });
});
