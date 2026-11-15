// PF-07: market orders arriving while an accepted tick is being processed. A tick in flight
// blocks admission (the order must see the tick's effects first), but it is transient: the order
// waits for the drain, bounded, instead of being refused, and the tick never costs the Engine its
// READY phase or a full mandatory-recovery pass. Genuine unavailability still refuses at once.
import { createLaunchSymbolRegistry, MockMarketDataProvider } from "@propfirm/providers";
import type { Clock } from "@propfirm/shared/time";
import { describe, expect, it } from "vitest";
import {
  EngineMarketData,
  QuoteStore,
  type MarketDataScheduler,
  type ScheduledTask,
} from "../../market-data/index.js";
import { EngineRuntime } from "../../runtime/application/index.js";
import { createHydratedAccountFixture } from "../../runtime/domain/engine-hot-state.fixture.js";
import type { OrderRecord } from "../domain/index.js";
import { OrderCommandError, OrderService } from "./order-service.js";
import type { OrderPersistencePort, PersistOrderInput, PersistOrderResult } from "./ports.js";

const NOW = new Date("2026-09-10T12:00:00.000Z");
// Distinct from the 1 000 ms provider retry delay, so the manual scheduler can target it.
const WAIT_MS = 1_250;

class FixedClock implements Clock {
  now() {
    return new Date(NOW);
  }
}

/** Timers run only when the test says so. */
class ManualScheduler implements MarketDataScheduler {
  readonly tasks: Array<{ delay: number; task: () => void; cancelled: boolean }> = [];

  schedule(delay: number, task: () => void): ScheduledTask {
    const scheduled = { delay, task, cancelled: false };
    this.tasks.push(scheduled);
    return { cancel: () => (scheduled.cancelled = true) };
  }

  runDelay(delay: number): number {
    let ran = 0;
    for (const scheduled of this.tasks.filter((task) => task.delay === delay)) {
      if (scheduled.cancelled) continue;
      scheduled.cancelled = true;
      scheduled.task();
      ran += 1;
    }
    return ran;
  }
}

class MemoryOrders implements OrderPersistencePort {
  readonly orders = new Map<string, OrderRecord>();
  findCalls = 0;
  createCalls = 0;

  findByCommand(accountId: string, clientCommandId: string): Promise<OrderRecord | undefined> {
    this.findCalls += 1;
    return Promise.resolve(this.orders.get(`${accountId}:${clientCommandId}`));
  }

  createOrReplay(input: PersistOrderInput): Promise<PersistOrderResult> {
    this.createCalls += 1;
    input.validateQuote?.();
    const key = `${input.command.accountId}:${input.command.clientCommandId}`;
    const existing = this.orders.get(key);
    if (existing !== undefined) return Promise.resolve({ outcome: "REPLAY", order: existing });
    const order: OrderRecord = Object.freeze({
      id: input.id,
      ...input.command,
      status: input.status,
      createdAt: input.createdAt,
      activatedAt: null,
      triggeredAt: null,
      filledAt: null,
      cancelledAt: null,
      rejectedAt: null,
      rejectionCode: null,
      version: 0n,
    });
    this.orders.set(key, order);
    return Promise.resolve({ outcome: "CREATED", order });
  }

  cancelPending(): never {
    throw new Error("not used");
  }
}

function gate() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

function tickControl() {
  let held: ReturnType<typeof gate> | undefined;
  let entered: ReturnType<typeof gate> | undefined;
  let duringTick: ((capability: object) => void | Promise<void>) | undefined;
  return {
    onAcceptedTick: async (_quote: unknown, capability: unknown) => {
      const hold = held;
      if (hold === undefined) return;
      entered?.release();
      await hold.promise;
      await duringTick?.(capability as object);
    },
    /** Starts a tick (via `emit`) whose callback stays open until `release()`. */
    async hold(emit: () => Promise<void>, during?: (capability: object) => void | Promise<void>) {
      held = gate();
      entered = gate();
      duringTick = during;
      const completion = emit();
      await entered.promise;
      const current = held;
      return {
        release: async () => {
          held = undefined;
          current.release();
          await completion;
          await settle();
        },
      };
    },
  };
}

function createMarketData(
  provider: MockMarketDataProvider,
  scheduler: MarketDataScheduler,
  onAcceptedTick: (quote: unknown, capability: unknown) => Promise<void>,
) {
  const registry = createLaunchSymbolRegistry();
  return new EngineMarketData({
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
    clock: new FixedClock(),
    scheduler,
    initialRetryMilliseconds: 1_000,
    maximumRetryMilliseconds: 30_000,
    onAcceptedTick,
  });
}

function emitter(provider: MockMarketDataProvider) {
  return (bid: string, ask: string) =>
    provider.emitTick({
      symbol: "EURUSD",
      rawSymbol: "EURUSD",
      bid,
      ask,
      providerTimestamp: NOW.toISOString(),
      receivedTimestamp: NOW.toISOString(),
    });
}

/** Market data alone: nothing reconciles it except the test. */
async function standaloneMarketData() {
  const provider = new MockMarketDataProvider();
  const scheduler = new ManualScheduler();
  const control = tickControl();
  const marketData = createMarketData(provider, scheduler, control.onAcceptedTick);
  const tick = emitter(provider);
  await marketData.start(["EURUSD"]);
  await tick("1.1", "1.1001");
  expect(marketData.reconcile()).toBe(true);
  return {
    marketData,
    provider,
    scheduler,
    holdTick: () => control.hold(() => tick("1.1002", "1.1003")),
  };
}

function harness(options: Readonly<{ admissionWaitMilliseconds?: number }> = {}) {
  const clock = new FixedClock();
  const scheduler = new ManualScheduler();
  const provider = new MockMarketDataProvider();
  const registry = createLaunchSymbolRegistry();
  const control = tickControl();
  const marketData = createMarketData(provider, scheduler, control.onAcceptedTick);
  const tradingDay = NOW.toISOString().slice(0, 10);
  const runtime = new EngineRuntime(
    "pf07-admission",
    {
      load: () =>
        Promise.resolve({
          accounts: ["account-1", "account-2"].map((id) => ({
            ...createHydratedAccountFixture(id, tradingDay),
            positions: [],
            pendingOrders: [],
            acceptedOrders: [],
          })),
          hydratedAt: NOW,
        }),
      ping: () => Promise.resolve(true),
    },
    { acquire: () => Promise.resolve(true), release: () => Promise.resolve() },
    marketData,
    { now: () => new Date(NOW) },
  );
  let recoveries = 0;
  runtime.registerRecoveryParticipant({
    load: () => Promise.resolve(),
    recover: () => {
      recoveries += 1;
      return Promise.resolve();
    },
  });
  const persistence = new MemoryOrders();
  let nextId = 0;
  const orders = new OrderService({
    runtime,
    persistence,
    marketData,
    symbolRegistry: registry,
    clock,
    createId: () => `order-${++nextId}`,
    ...(options.admissionWaitMilliseconds === undefined
      ? { admissionWaitMilliseconds: WAIT_MS }
      : { admissionWaitMilliseconds: options.admissionWaitMilliseconds }),
  });
  const tick = emitter(provider);
  return {
    marketData,
    orders,
    persistence,
    provider,
    runtime,
    scheduler,
    recoveries: () => recoveries,
    async start() {
      await runtime.start();
      await tick("1.1", "1.1001");
      await settle();
      expect(runtime.status().phase).toBe("READY");
    },
    holdTick: (during?: (capability: object) => void | Promise<void>) =>
      control.hold(() => tick("1.1002", "1.1003"), during),
    place(accountId = "account-1", clientCommandId = "command-1") {
      return orders.place({
        accountId,
        clientCommandId,
        orderType: "MARKET",
        side: "BUY",
        symbol: "EURUSD",
        requestedVolume: "0.10",
      });
    },
  };
}

async function refusalCode(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error: unknown) {
    if (error instanceof OrderCommandError) return error.code;
    throw error;
  }
  return "ACCEPTED";
}

describe("PF-07 market data: a tick in flight is transient", () => {
  it("blocks admission while a tick is processed but keeps process authority afterwards (T1)", async () => {
    const test = await standaloneMarketData();
    const tick = await test.holdTick();
    try {
      expect(test.marketData.isReady()).toBe(false);
      // A fill inside the tick re-publishes the required symbols (execution-service).
      test.marketData.updateRequiredSymbols(["EURUSD"]);
      expect(test.marketData.isReady()).toBe(false);
    } finally {
      await tick.release();
    }
    // No reconcile() call: authority was never lost, only the queue was busy.
    expect(test.marketData.isReady()).toBe(true);
    expect(test.marketData.hasProcessAuthority()).toBe(true);
    await test.marketData.stop();
  });

  it("keeps authority when the symbol freshness check fires while a tick is in flight", async () => {
    const test = await standaloneMarketData();
    const tick = await test.holdTick();
    // received + 30 000 ms stale window + 1 ms, on a frozen clock.
    expect(test.scheduler.runDelay(30_001)).toBe(1);
    await tick.release();
    expect(test.marketData.isReady()).toBe(true);
    await test.marketData.stop();
  });

  it("still latches readiness when the feed is genuinely lost during a tick", async () => {
    const test = await standaloneMarketData();
    const tick = await test.holdTick();
    test.provider.simulateRecovering();
    test.provider.simulateReconnect();
    await tick.release();
    expect(test.marketData.isReady()).toBe(false);
    expect(test.marketData.hasProcessAuthority()).toBe(false);
    expect(test.marketData.reconcile()).toBe(true);
    await test.marketData.stop();
  });

  it("resolves a drain wait at once when idle, on drain, false on timeout and false on feed loss", async () => {
    const scheduler = new ManualScheduler();
    const provider = new MockMarketDataProvider();
    const control = tickControl();
    const marketData = createMarketData(provider, scheduler, control.onAcceptedTick);
    const tick = emitter(provider);
    await marketData.start(["EURUSD"]);
    await tick("1.1", "1.1001");
    marketData.reconcile();
    await expect(marketData.whenAcceptedTicksDrained(WAIT_MS)).resolves.toBe(true);
    let held = await control.hold(() => tick("1.1002", "1.1003"));
    const drained = marketData.whenAcceptedTicksDrained(WAIT_MS);
    await held.release();
    await expect(drained).resolves.toBe(true);
    held = await control.hold(() => tick("1.1004", "1.1005"));
    const timedOut = marketData.whenAcceptedTicksDrained(WAIT_MS);
    expect(scheduler.runDelay(WAIT_MS)).toBe(1);
    await expect(timedOut).resolves.toBe(false);
    const lost = marketData.whenAcceptedTicksDrained(WAIT_MS);
    provider.simulateRecovering();
    await expect(lost).resolves.toBe(false);
    await held.release();
    await marketData.stop();
  });
});

describe("PF-07 runtime: a fill inside a tick keeps the Engine READY", () => {
  it("does not leave READY or rerun mandatory recovery when a tick synchronizes requirements (T2)", async () => {
    const test = harness();
    await test.start();
    const before = test.recoveries();
    const phases: string[] = [];
    const tick = await test.holdTick(() => {
      test.runtime.synchronizeMarketDataRequirements();
      phases.push(test.runtime.status().phase);
    });
    await tick.release();
    phases.push(test.runtime.status().phase);
    await test.runtime.refreshReadiness();
    phases.push(test.runtime.status().phase);
    expect(phases).toEqual(["READY", "READY", "READY"]);
    expect(test.recoveries()).toBe(before);
    await test.runtime.stop();
  });

  it("still leaves READY and reruns mandatory recovery after a genuine feed loss", async () => {
    const test = harness();
    await test.start();
    const before = test.recoveries();
    test.provider.simulateRecovering();
    await settle();
    expect(test.runtime.status().phase).not.toBe("READY");
    test.provider.simulateReconnect();
    await settle();
    await test.runtime.refreshReadiness();
    expect(test.runtime.status().phase).toBe("READY");
    expect(test.recoveries()).toBeGreaterThan(before);
    await test.runtime.stop();
  });
});

describe("PF-07 orders: wait for the tick instead of refusing", () => {
  it("admits a market order placed while a tick is in flight once the tick drains (T3)", async () => {
    const test = harness();
    await test.start();
    const tick = await test.holdTick();
    const placed = test.place();
    await settle();
    expect(test.persistence.createCalls).toBe(0);
    await tick.release();
    await expect(placed).resolves.toMatchObject({ status: "ACCEPTED", orderType: "MARKET" });
    expect(test.persistence.createCalls).toBe(1);
    await test.runtime.stop();
  });

  it("refuses when the tick outlasts the bounded wait, with nothing persisted", async () => {
    const test = harness();
    await test.start();
    const tick = await test.holdTick();
    const placed = refusalCode(test.place());
    await settle();
    expect(test.scheduler.runDelay(WAIT_MS)).toBe(1);
    expect(await placed).toBe("ENGINE_UNAVAILABLE");
    expect(test.persistence.createCalls).toBe(0);
    await tick.release();
    await test.runtime.stop();
  });

  it("refuses at once when the feed is lost while the order waits", async () => {
    const test = harness();
    await test.start();
    const tick = await test.holdTick();
    const placed = refusalCode(test.place());
    await settle();
    test.provider.simulateRecovering();
    expect(await placed).toBe("ENGINE_UNAVAILABLE");
    expect(test.persistence.createCalls).toBe(0);
    await tick.release();
    await test.runtime.stop();
  });

  it("evaluates the waiting order after the tick's account effect, never ahead of it", async () => {
    const test = harness();
    await test.start();
    const tick = await test.holdTick(() => {
      // The tick's risk decision for this account lands before the order is admitted.
      test.runtime.hotState?.updateAccountStatus("account-1", "BREACH_PROCESSING");
    });
    const placed = refusalCode(test.place());
    await settle();
    await tick.release();
    expect(await placed).toBe("ACCOUNT_LOCKED");
    expect(test.persistence.createCalls).toBe(0);
    await test.runtime.stop();
  });

  it("waits outside the account lane, so the tick's own account work is never blocked", async () => {
    const test = harness();
    await test.start();
    const order: string[] = [];
    const tick = await test.holdTick(async (capability) => {
      await test.runtime.executeAcceptedTickAccountCommand(capability, "account-1", () => {
        order.push("tick-account-work");
        return Promise.resolve();
      });
    });
    const placed = test.place().then((result) => {
      order.push("order-admitted");
      return result;
    });
    await settle();
    await tick.release();
    await placed;
    expect(order).toEqual(["tick-account-work", "order-admitted"]);
    await test.runtime.stop();
  });

  it("serves an exact replay during a tick without waiting", async () => {
    const test = harness();
    await test.start();
    const first = await test.place();
    const tick = await test.holdTick();
    try {
      await expect(test.place()).resolves.toEqual(first);
      expect(test.persistence.createCalls).toBe(1);
    } finally {
      await tick.release();
    }
    await test.runtime.stop();
  });

  it("refuses without waiting or retrying when the feed is down and no tick is in flight", async () => {
    const test = harness();
    await test.start();
    test.provider.simulateRecovering();
    expect(await refusalCode(test.place())).toBe("ENGINE_UNAVAILABLE");
    expect(test.persistence.findCalls).toBeLessThanOrEqual(1);
    expect(test.scheduler.tasks.filter((task) => task.delay === WAIT_MS)).toHaveLength(0);
    await test.runtime.stop();
  });

  it("keeps the previous refusal when no admission wait is configured", async () => {
    const test = harness({ admissionWaitMilliseconds: 0 });
    await test.start();
    const tick = await test.holdTick();
    const placed = refusalCode(test.place());
    await settle();
    expect(await placed).toBe("ENGINE_UNAVAILABLE");
    await tick.release();
    await test.runtime.stop();
  });
});
