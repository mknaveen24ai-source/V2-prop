import { describe, expect, it } from "vitest";
import { createLaunchSymbolRegistry } from "@propfirm/providers";
import type { Clock } from "@propfirm/shared/time";
import { TradableQuoteUnavailableError } from "../../market-data/index.js";
import { EngineRuntime } from "../../runtime/application/index.js";
import { createHydratedAccountFixture } from "../../runtime/domain/engine-hot-state.fixture.js";
import type { HydratedTradingAccount } from "../../runtime/domain/index.js";
import type {
  CancelPendingOrderPersistenceResult,
  OrderPersistencePort,
  PersistOrderInput,
  PersistOrderResult,
  NewsWindowGuardPort,
} from "./ports.js";
import { OrderPersistenceFailure } from "./ports.js";
import { OrderCommandError, OrderService } from "./order-service.js";
import type { OrderRecord, PlaceOrderCommand } from "../domain/index.js";

const NOW = new Date("2026-09-05T12:00:00.000Z");

class FixedClock implements Clock {
  now() {
    return new Date(NOW);
  }
}

class QuoteGate {
  readonly allowed = new Set<string>();
  reason: ConstructorParameters<typeof TradableQuoteUnavailableError>[1] =
    "CURRENT_FEED_QUOTE_MISSING";
  readonly checked: string[] = [];

  requireTradableQuote(symbol: string) {
    this.checked.push(symbol);
    if (!this.allowed.has(symbol)) throw new TradableQuoteUnavailableError(symbol, this.reason);
    return Object.freeze({ symbol });
  }
}

class MemoryOrderPersistence implements OrderPersistencePort {
  readonly orders = new Map<string, OrderRecord>();
  failCreate = false;
  failCancel = false;
  onCreate: ((input: PersistOrderInput) => Promise<void>) | undefined;

  findByCommand(accountId: string, clientCommandId: string): Promise<OrderRecord | undefined> {
    return Promise.resolve(this.orders.get(`${accountId}:${clientCommandId}`));
  }

  async createOrReplay(input: PersistOrderInput): Promise<PersistOrderResult> {
    if (this.failCreate) throw new OrderPersistenceFailure("create failed");
    await this.onCreate?.(input);
    const key = `${input.command.accountId}:${input.command.clientCommandId}`;
    const existing = this.orders.get(key);
    if (existing !== undefined) return { outcome: "REPLAY", order: existing };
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
    return { outcome: "CREATED", order };
  }

  cancelPending(
    accountId: string,
    orderId: string,
    cancelledAt: Date,
  ): Promise<CancelPendingOrderPersistenceResult> {
    if (this.failCancel) throw new OrderPersistenceFailure("cancel failed");
    const entry = [...this.orders.entries()].find(([, order]) => order.id === orderId);
    if (entry === undefined) return Promise.resolve({ outcome: "NOT_FOUND" });
    const [key, order] = entry;
    if (order.accountId !== accountId) return Promise.resolve({ outcome: "ACCOUNT_MISMATCH" });
    if (order.status === "CANCELLED") {
      return Promise.resolve({ outcome: "ALREADY_CANCELLED", order });
    }
    if (order.status !== "PENDING") return Promise.resolve({ outcome: "NOT_PENDING" });
    const cancelled = Object.freeze({
      ...order,
      status: "CANCELLED" as const,
      cancelledAt,
      version: order.version + 1n,
    });
    this.orders.set(key, cancelled);
    return Promise.resolve({ outcome: "CANCELLED", order: cancelled });
  }
}

function account(id: string, status: HydratedTradingAccount["status"] = "ACTIVE") {
  return {
    ...createHydratedAccountFixture(id, NOW.toISOString().slice(0, 10)),
    status,
    positions: [],
    pendingOrders: [],
    acceptedOrders: [],
  } satisfies HydratedTradingAccount;
}

async function harness(accounts = [account("account-1")], newsWindow?: NewsWindowGuardPort) {
  const requiredSymbols: string[] = [];
  let runtimeReady = true;
  const runtime = new EngineRuntime(
    "orders-test",
    {
      load: () => Promise.resolve({ accounts, hydratedAt: NOW }),
      ping: () => Promise.resolve(true),
    },
    { acquire: () => Promise.resolve(true), release: () => Promise.resolve() },
    {
      start: () => Promise.resolve(),
      updateRequiredSymbols: (symbols) =>
        requiredSymbols.splice(0, requiredSymbols.length, ...symbols),
      isReady: () => runtimeReady,
      reconcile: () => runtimeReady,
      onStateChange: () => () => undefined,
      stopAccepting: () => {
        runtimeReady = false;
      },
      stop: () => Promise.resolve(),
    },

    { now: () => new Date(NOW) },
  );
  await runtime.start();
  const persistence = new MemoryOrderPersistence();
  const quotes = new QuoteGate();
  let nextId = 1;
  const service = new OrderService({
    runtime,
    persistence,
    marketData: quotes,
    symbolRegistry: createLaunchSymbolRegistry(),
    clock: new FixedClock(),
    createId: () => `order-${nextId++}`,
    ...(newsWindow === undefined ? {} : { newsWindow }),
  });
  return {
    runtime,
    persistence,
    quotes,
    requiredSymbols,
    service,
    setRuntimeReady: (ready: boolean) => {
      runtimeReady = ready;
      runtime.synchronizeMarketDataRequirements();
    },
  };
}

function marketCommand(overrides: Partial<PlaceOrderCommand> = {}): PlaceOrderCommand {
  return {
    accountId: "account-1",
    clientCommandId: "command-1",
    orderType: "MARKET",
    side: "BUY",
    symbol: "NAS100",
    requestedVolume: "1",
    ...overrides,
  };
}

async function expectCode(promise: Promise<unknown>, code: string) {
  try {
    await promise;
    expect.fail(`Expected ${code}`);
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(OrderCommandError);
    expect((error as OrderCommandError).code).toBe(code);
  }
}

describe("Day 31 order application service", () => {
  it("enforces the server-side news window before a new order is persisted", async () => {
    const calls: unknown[] = [];
    const newsWindow: NewsWindowGuardPort = {
      enforce: (input) => {
        calls.push(input);
        return Promise.reject(
          Object.assign(new Error("restricted"), {
            code: "NEWS_RESTRICTED",
            disposition: "WARNING",
            accountId: input.accountId,
          }),
        );
      },
    };
    const test = await harness(
      [
        {
          ...account("account-1"),
          purpose: "FUNDED",
          dailyRiskState: null,
          drawdownState: {
            drawdownType: "STATIC",
            referenceBalance: "100000",
            highestBalance: null,
            currentFloor: "98000",
            rulePercent: "2",
            version: 1n,
          },
        },
      ],
      newsWindow,
    );
    test.quotes.allowed.add("NAS100");
    await expectCode(test.service.place(marketCommand()), "NEWS_RESTRICTED");
    expect(calls).toEqual([
      {
        accountId: "account-1",
        symbol: "NAS100",
        actionType: "OPEN_TRADE",
        logicalActionId: "command-1",
        occurredAt: NOW,
      },
    ]);
    expect(test.persistence.orders.size).toBe(0);
    await test.runtime.stop();
  });

  it("bypasses only the news guard for evaluations", async () => {
    const enforce = () => Promise.reject(new Error("Evaluation must not consult funded authority"));
    const test = await harness([account("account-1")], { enforce });
    test.quotes.allowed.add("NAS100");
    await expect(test.service.place(marketCommand())).resolves.toMatchObject({
      status: "ACCEPTED",
    });
    test.quotes.allowed.clear();
    await expectCode(
      test.service.place({ ...marketCommand(), clientCommandId: "no-quote" }),
      "FEED_UNAVAILABLE",
    );
    await test.runtime.stop();
  });

  it.each(["BUY", "SELL"] as const)(
    "accepts a valid MARKET %s without creating pending state",
    async (side) => {
      const test = await harness();
      test.quotes.allowed.add("NAS100");
      const order = await test.service.place(marketCommand({ side }));
      expect(order.status).toBe("ACCEPTED");
      expect(test.runtime.hotState?.pendingOrderCount).toBe(0);
      expect(test.runtime.hotState?.acceptedOrderCount).toBe(1);
      expect(test.runtime.hotState?.acceptedOrdersForAccount("account-1")).toMatchObject([
        { id: order.id, tradingAccountId: "account-1", orderType: "MARKET" },
      ]);
      expect(test.requiredSymbols).toEqual(["NAS100"]);
      await test.runtime.stop();
    },
  );

  it("rejects malformed order shapes before persistence", async () => {
    const test = await harness();
    test.quotes.allowed.add("NAS100");
    await expectCode(test.service.place(marketCommand({ requestedPrice: "100" })), "INVALID_ORDER");
    await expectCode(test.service.place(marketCommand({ orderType: "LIMIT" })), "INVALID_ORDER");
    await expectCode(test.service.place(marketCommand({ requestedVolume: "0" })), "INVALID_ORDER");
    expect(test.persistence.orders.size).toBe(0);
    await test.runtime.stop();
  });

  it.each(["UNKNOWN", "USTEC", "DE30", "FR40", "BTCUSD"])(
    "rejects non-canonical or disabled symbol %s",
    async (symbol) => {
      const test = await harness();
      await expectCode(test.service.place(marketCommand({ symbol })), "SYMBOL_NOT_TRADABLE");
      expect(test.quotes.checked).toEqual([]);
      await test.runtime.stop();
    },
  );

  it("checks the exact requested canonical symbol even while the Engine is globally READY", async () => {
    const test = await harness();
    test.quotes.allowed.add("EURUSD");
    await expectCode(test.service.place(marketCommand({ symbol: "NAS100" })), "FEED_UNAVAILABLE");
    expect(test.runtime.status().ready).toBe(true);
    expect(test.quotes.checked).toEqual(["NAS100"]);
    expect(test.persistence.orders.size).toBe(0);
    await test.runtime.stop();
  });

  it.each(["QUOTE_STALE", "PROVIDER_NOT_CONNECTED"] as const)(
    "rejects requested-symbol market data state %s",
    async (reason) => {
      const test = await harness();
      test.quotes.reason = reason;
      await expectCode(test.service.place(marketCommand()), "FEED_UNAVAILABLE");
      await test.runtime.stop();
    },
  );

  it("replays the same command and rejects a conflicting command ID reuse", async () => {
    const test = await harness();
    test.quotes.allowed.add("NAS100");
    const first = await test.service.place(marketCommand({ requestedVolume: "1.0" }));
    const replay = await test.service.place(marketCommand({ requestedVolume: "1.000" }));
    expect(replay.id).toBe(first.id);
    expect(test.persistence.orders.size).toBe(1);
    await expectCode(
      test.service.place(marketCommand({ requestedVolume: "2" })),
      "IDEMPOTENCY_KEY_CONFLICT",
    );
    expect(test.persistence.orders.size).toBe(1);
    expect(test.service.statistics().duplicateCommands).toBe(2);
    await test.runtime.stop();
  });

  it("recovers an existing identical command without requiring a new quote", async () => {
    const test = await harness();
    test.quotes.allowed.add("NAS100");
    const first = await test.service.place(marketCommand());
    test.quotes.allowed.delete("NAS100");
    const replay = await test.service.place(marketCommand());
    expect(replay.id).toBe(first.id);
    expect(test.quotes.checked).toEqual(["NAS100"]);
    await test.runtime.stop();
  });

  it("replays or conflicts durably while runtime market-data readiness is false", async () => {
    const test = await harness();
    test.quotes.allowed.add("NAS100");
    const original = marketCommand({
      orderType: "LIMIT",
      requestedPrice: "20000",
      requestedVolume: "1.0",
    });
    const first = await test.service.place(original);
    test.setRuntimeReady(false);
    expect(test.runtime.status()).toMatchObject({ phase: "WAITING_FOR_MARKET_DATA", ready: false });

    await expect(
      test.service.place({ ...original, requestedVolume: "1.000" }),
    ).resolves.toMatchObject({ id: first.id });
    await expectCode(
      test.service.place({ ...original, requestedVolume: "2" }),
      "IDEMPOTENCY_KEY_CONFLICT",
    );
    await expectCode(
      test.service.place({ ...original, clientCommandId: "new-command" }),
      "ENGINE_UNAVAILABLE",
    );
    expect(test.persistence.orders.size).toBe(1);
    await test.runtime.stop();
  });

  it.each(["LIMIT", "STOP"] as const)(
    "persists %s as PENDING and indexes it by account and symbol",
    async (orderType) => {
      const test = await harness();
      test.quotes.allowed.add("NAS100");
      const order = await test.service.place(marketCommand({ orderType, requestedPrice: "20000" }));
      expect(order.status).toBe("PENDING");
      expect(test.runtime.hotState?.pendingOrdersForAccount("account-1")).toHaveLength(1);
      expect(test.runtime.hotState?.pendingOrdersForSymbol("NAS100")).toHaveLength(1);
      expect(test.requiredSymbols).toEqual(["NAS100"]);
      await test.runtime.stop();
    },
  );

  it("cancels once, removes hot indexes, and makes repetition idempotent", async () => {
    const test = await harness();
    test.quotes.allowed.add("NAS100");
    const pending = await test.service.place(
      marketCommand({ orderType: "LIMIT", requestedPrice: "20000" }),
    );
    const cancelled = await test.service.cancel({ accountId: "account-1", orderId: pending.id });
    expect(cancelled).toMatchObject({ status: "CANCELLED", version: 1n, cancelledAt: NOW });
    expect(test.runtime.hotState?.pendingOrderCount).toBe(0);
    expect(test.runtime.hotState?.pendingOrdersForSymbol("NAS100")).toEqual([]);
    const replay = await test.service.cancel({ accountId: "account-1", orderId: pending.id });
    expect(replay.version).toBe(1n);
    expect(test.service.statistics().ordersCancelled).toBe(1);
    await test.runtime.stop();
  });

  it("rejects cross-account and unknown cancellation", async () => {
    const test = await harness([account("account-1"), account("account-2")]);
    test.quotes.allowed.add("NAS100");
    const pending = await test.service.place(
      marketCommand({ orderType: "STOP", requestedPrice: "21000" }),
    );
    await expectCode(
      test.service.cancel({ accountId: "account-2", orderId: pending.id }),
      "ORDER_NOT_FOUND",
    );
    await expectCode(
      test.service.cancel({ accountId: "account-1", orderId: "missing" }),
      "ORDER_NOT_FOUND",
    );
    expect(test.runtime.hotState?.pendingOrderCount).toBe(1);
    await test.runtime.stop();
  });

  it("rejects cancellation of an order that is not pending", async () => {
    const test = await harness();
    test.quotes.allowed.add("NAS100");
    const accepted = await test.service.place(marketCommand());
    await expectCode(
      test.service.cancel({ accountId: "account-1", orderId: accepted.id }),
      "ORDER_NOT_PENDING",
    );
    await test.runtime.stop();
  });

  it("does not create phantom hot state when persistence fails", async () => {
    const test = await harness();
    test.quotes.allowed.add("NAS100");
    test.persistence.failCreate = true;
    await expectCode(
      test.service.place(marketCommand({ orderType: "LIMIT", requestedPrice: "20000" })),
      "PERSISTENCE_FAILURE",
    );
    expect(test.runtime.hotState?.pendingOrderCount).toBe(0);
    await test.runtime.stop();
  });

  it("does not persist when the account is absent from owned hot state", async () => {
    const test = await harness();
    test.quotes.allowed.add("NAS100");
    await expectCode(
      test.service.place(marketCommand({ accountId: "not-owned" })),
      "ENGINE_UNAVAILABLE",
    );
    expect(test.persistence.orders.size).toBe(0);
    await test.runtime.stop();
  });

  it("does not remove pending hot state when cancellation persistence fails", async () => {
    const test = await harness();
    test.quotes.allowed.add("NAS100");
    const pending = await test.service.place(
      marketCommand({ orderType: "LIMIT", requestedPrice: "20000" }),
    );
    test.persistence.failCancel = true;
    await expectCode(
      test.service.cancel({ accountId: "account-1", orderId: pending.id }),
      "PERSISTENCE_FAILURE",
    );
    expect(test.runtime.hotState?.getPendingOrder(pending.id)).toBeDefined();
    await test.runtime.stop();
  });

  it("rechecks requested-symbol safety when queued work reaches the account front", async () => {
    const test = await harness();
    test.quotes.allowed.add("NAS100");
    let releaseFirst: (() => void) | undefined;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let calls = 0;
    test.persistence.onCreate = async () => {
      calls += 1;
      if (calls === 1) await firstGate;
    };
    const first = test.service.place(marketCommand({ clientCommandId: "first" }));
    await Promise.resolve();
    const second = test.service.place(marketCommand({ clientCommandId: "second" }));
    await Promise.resolve();
    test.quotes.allowed.delete("NAS100");
    releaseFirst?.();
    await expect(first).resolves.toMatchObject({ clientCommandId: "first" });
    await expectCode(second, "FEED_UNAVAILABLE");
    expect(test.persistence.orders.size).toBe(1);
    await test.runtime.stop();
  });

  it("does not begin a queued order after shutdown removes readiness", async () => {
    const test = await harness();
    test.quotes.allowed.add("NAS100");
    let releaseFirst: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let calls = 0;
    test.persistence.onCreate = async () => {
      calls += 1;
      if (calls === 1) await gate;
    };
    const first = test.service.place(marketCommand({ clientCommandId: "first" }));
    await Promise.resolve();
    const queued = test.service.place(marketCommand({ clientCommandId: "queued" }));
    await Promise.resolve();
    const stopped = test.runtime.stop();
    releaseFirst?.();
    await expect(first).resolves.toMatchObject({ clientCommandId: "first" });
    await expectCode(queued, "ENGINE_UNAVAILABLE");
    await stopped;
    expect(test.persistence.orders.size).toBe(1);
  });

  it("does not globally serialize commands for different accounts", async () => {
    const test = await harness([account("account-1"), account("account-2")]);
    test.quotes.allowed.add("NAS100");
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = new Set<string>();
    test.persistence.onCreate = async (input) => {
      started.add(input.command.accountId);
      await gate;
    };
    const first = test.service.place(
      marketCommand({ accountId: "account-1", clientCommandId: "a" }),
    );
    const second = test.service.place(
      marketCommand({ accountId: "account-2", clientCommandId: "b" }),
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(started).toEqual(new Set(["account-1", "account-2"]));
    release?.();
    await Promise.all([first, second]);
    await test.runtime.stop();
  });

  it.each(["LOCKED", "BREACH_PROCESSING"] as const)(
    "rejects %s accounts before persistence",
    async (status) => {
      const test = await harness([
        account("account-1", status === "BREACH_PROCESSING" ? "ACTIVE" : status),
      ]);
      if (status === "BREACH_PROCESSING") {
        test.runtime.hotState?.updateAccountStatus("account-1", status);
      }
      test.quotes.allowed.add("NAS100");
      await expectCode(test.service.place(marketCommand()), "ACCOUNT_LOCKED");
      expect(test.persistence.orders.size).toBe(0);
      await test.runtime.stop();
    },
  );
});
