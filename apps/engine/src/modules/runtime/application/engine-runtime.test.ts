import { describe, expect, it } from "vitest";
import { createHydratedAccountFixture } from "../domain/engine-hot-state.fixture.js";
import { EngineRuntime, EngineRuntimeUnavailableError } from "./engine-runtime.js";
import type {
  EngineHydrationRepository,
  EngineOwnershipPort,
  MarketDataReadinessPort,
} from "./ports.js";

class RepositoryStub implements EngineHydrationRepository {
  loadCount = 0;
  healthy = true;

  constructor(private readonly accounts = [createHydratedAccountFixture("account-1")]) {}

  load() {
    this.loadCount += 1;
    return Promise.resolve({ accounts: this.accounts, hydratedAt: new Date() });
  }

  ping() {
    return Promise.resolve(this.healthy);
  }
}

class OwnershipStub implements EngineOwnershipPort {
  acquired = true;
  releaseCount = 0;

  constructor(private readonly onRelease?: () => void) {}

  acquire() {
    return Promise.resolve(this.acquired);
  }

  release() {
    this.releaseCount += 1;
    this.onRelease?.();
    return Promise.resolve();
  }
}

class MarketDataStub implements MarketDataReadinessPort {
  ready = false;

  isReady() {
    return this.ready;
  }
}

describe("Engine runtime lifecycle", () => {
  it("hydrates once, serves hot indexes without database reads and gates on market data", async () => {
    const repository = new RepositoryStub();
    const ownership = new OwnershipStub();
    const marketData = new MarketDataStub();
    const runtime = new EngineRuntime("engine-test", repository, ownership, marketData);

    expect(await runtime.start()).toMatchObject({
      phase: "WAITING_FOR_MARKET_DATA",
      ready: false,
      accountCount: 1,
      positionCount: 1,
      pendingOrderCount: 1,
      symbolCount: 2,
    });
    expect(runtime.hotState?.requireAccount("account-1").balance).toBe("100100");
    expect(runtime.hotState?.accountIdsForSymbol("EURUSD")).toEqual(["account-1"]);
    expect(repository.loadCount).toBe(1);

    marketData.ready = true;
    expect(await runtime.refreshReadiness()).toMatchObject({ phase: "READY", ready: true });
    repository.healthy = false;
    expect(await runtime.refreshReadiness()).toMatchObject({ phase: "READY", ready: false });
    expect(repository.loadCount).toBe(1);
  });

  it("becomes ready without market data when there are no owned accounts", async () => {
    const runtime = new EngineRuntime(
      "engine-empty",
      new RepositoryStub([]),
      new OwnershipStub(),
      new MarketDataStub(),
    );
    expect(await runtime.start()).toMatchObject({ phase: "READY", ready: true, accountCount: 0 });
  });

  it("fails closed when ownership is held by another Engine", async () => {
    const repository = new RepositoryStub();
    const ownership = new OwnershipStub();
    ownership.acquired = false;
    const runtime = new EngineRuntime("engine-loser", repository, ownership, new MarketDataStub());

    expect(await runtime.start()).toMatchObject({ phase: "OWNERSHIP_UNRESOLVED", ready: false });
    expect(repository.loadCount).toBe(0);
  });

  it("fails reconciliation for missing risk state and incomplete breach recovery", async () => {
    const invalid = {
      ...createHydratedAccountFixture("account-risk"),
      status: "BREACH_PROCESSING" as const,
      dailyRiskState: null,
      drawdownState: null,
    };
    const runtime = new EngineRuntime(
      "engine-invalid",
      new RepositoryStub([invalid]),
      new OwnershipStub(),
      new MarketDataStub(),
    );

    const status = await runtime.start();
    expect(status).toMatchObject({ phase: "RECONCILIATION_FAILED", ready: false });
    expect(status.reconciliationIssues.map((issue) => issue.code).sort()).toEqual([
      "BREACH_RECOVERY_REQUIRED",
      "DAILY_RISK_STATE_MISSING",
      "DRAWDOWN_STATE_MISSING",
    ]);
  });

  it("rejects new commands and drains an accepted command before releasing ownership", async () => {
    const events: string[] = [];
    const ownership = new OwnershipStub(() => events.push("ownership-released"));
    const marketData = new MarketDataStub();
    marketData.ready = true;
    const runtime = new EngineRuntime("engine-stop", new RepositoryStub(), ownership, marketData);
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
    expect(runtime.status()).toMatchObject({ phase: "STOPPING", ready: false });
    expect(() => runtime.executeAccountCommand("account-1", () => Promise.resolve())).toThrowError(
      EngineRuntimeUnavailableError,
    );
    expect(ownership.releaseCount).toBe(0);

    finishCommand?.();
    await command;
    expect(await stopped).toMatchObject({ phase: "STOPPED", ready: false });
    expect(ownership.releaseCount).toBe(1);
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

  it("serializes commands per account and completes work accepted before STOPPING", async () => {
    const marketData = new MarketDataStub();
    marketData.ready = true;
    const runtime = new EngineRuntime(
      "engine-commands",
      new RepositoryStub(),
      new OwnershipStub(),
      marketData,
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
    await expect(second).resolves.toBe("second");
    expect(events).toEqual(["first-start", "first-end", "second-start"]);
    await stopped;
  });
});
