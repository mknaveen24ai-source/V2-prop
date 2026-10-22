import { describe, expect, it } from "vitest";
import type { Clock } from "@propfirm/shared/time";
import { TradableQuoteUnavailableError } from "../../market-data/index.js";
import { EngineRuntimeUnavailableError } from "../../runtime/application/index.js";
import { createHydratedAccountFixture } from "../../runtime/domain/engine-hot-state.fixture.js";
import {
  EngineHotState,
  type HydratedAcceptedOrder,
  type HydratedPosition,
  type HydratedTradingAccount,
} from "../../runtime/domain/index.js";
import type {
  MarketExecutionQuote,
  MarketExecutionPolicyDecision,
  OpeningExecutionPersistencePort,
  OpeningPositionRecord,
  PersistOpeningExecutionInput,
  PersistOpeningExecutionResult,
} from "./ports.js";
import { OrderPersistenceFailure } from "./ports.js";
import { MarketExecutionService } from "./execution-service.js";

const NOW = new Date("2026-09-06T12:00:00.000Z");

function acceptedOrder(side: "BUY" | "SELL" = "BUY"): HydratedAcceptedOrder {
  return Object.freeze({
    id: `market-${side.toLowerCase()}`,
    tradingAccountId: "account-1",
    orderType: "MARKET",
    side,
    symbol: "NAS100",
    requestedVolume: "2",
    requestedPrice: null,
    stopLoss: "19000",
    takeProfit: "22000",
    version: 0n,
  });
}

class MemoryExecutionPersistence implements OpeningExecutionPersistencePort {
  readonly inputs: PersistOpeningExecutionInput[] = [];
  lastPosition: OpeningPositionRecord | undefined;
  fail = false;
  outcome: PersistOpeningExecutionResult["outcome"] = "FILLED";

  constructor(
    private readonly events: string[],
    private readonly side: "BUY" | "SELL",
  ) {}

  persistOpeningExecution(
    input: PersistOpeningExecutionInput,
  ): Promise<PersistOpeningExecutionResult> {
    this.events.push("persist");
    this.inputs.push(input);
    if (this.fail) return Promise.reject(new OrderPersistenceFailure("failed"));
    if (this.outcome === "ALREADY_FILLED") {
      return Promise.resolve({
        outcome: "ALREADY_FILLED",
        position: {
          id: "durable-position",
          tradingAccountId: input.accountId,
          symbol: "NAS100",
          side: this.side,
          initialVolume: "2",
          openVolume: "2",
          entryPrice: "99",
          requiredMargin: input.requiredMargin,
          stopLoss: null,
          takeProfit: null,
          openedAt: NOW,
          status: "OPEN",
          version: 0n,
        },
        order: {
          id: input.orderId,
          accountId: input.accountId,
          clientCommandId: "command",
          orderType: "MARKET",
          side: this.side,
          symbol: "NAS100",
          requestedVolume: "2",
          requestedPrice: null,
          stopLoss: null,
          takeProfit: null,
          status: "FILLED",
          createdAt: NOW,
          activatedAt: null,
          triggeredAt: null,
          filledAt: NOW,
          cancelledAt: null,
          rejectedAt: null,
          rejectionCode: null,
          version: 1n,
        },
      });
    }
    if (this.outcome !== "FILLED") return Promise.resolve({ outcome: this.outcome });
    const position = Object.freeze({
      id: input.positionId,
      tradingAccountId: input.accountId,
      symbol: "NAS100",
      side: this.side,
      initialVolume: "2",
      openVolume: "2",
      entryPrice: input.executionPrice,
      requiredMargin: input.requiredMargin,
      stopLoss: "19000",
      takeProfit: "22000",
      openedAt: input.executedAt,
      status: "OPEN" as const,
      version: 0n,
    });
    this.lastPosition = position;
    return Promise.resolve({
      outcome: "FILLED",
      order: {
        id: input.orderId,
        accountId: input.accountId,
        clientCommandId: "command",
        orderType: "MARKET",
        side: this.side,
        symbol: "NAS100",
        requestedVolume: "2",
        requestedPrice: null,
        stopLoss: "19000",
        takeProfit: "22000",
        status: "FILLED",
        createdAt: NOW,
        activatedAt: null,
        triggeredAt: null,
        filledAt: NOW,
        cancelledAt: null,
        rejectedAt: null,
        rejectionCode: null,
        version: 1n,
      },
      position,
    });
  }
}

class ObservedHotState extends EngineHotState {
  readonly addedPositions: HydratedPosition[] = [];
  failPositionAddition = false;

  constructor(
    snapshot: ConstructorParameters<typeof EngineHotState>[0],
    private readonly events: string[],
  ) {
    super(snapshot);
  }

  override addPosition(position: HydratedPosition): void {
    this.events.push("add-position");
    this.addedPositions.push(position);
    if (this.failPositionAddition) throw new Error("Injected hot-state Position failure");
    super.addPosition(position);
  }

  override removeAcceptedOrder(
    orderId: string,
    accountId?: string,
  ): HydratedAcceptedOrder | undefined {
    this.events.push("remove-accepted");
    return super.removeAcceptedOrder(orderId, accountId);
  }
}

function harness(
  options: {
    side?: "BUY" | "SELL";
    accountStatus?: HydratedTradingAccount["status"];
    quoteUnavailable?: "CURRENT_FEED_QUOTE_MISSING" | "QUOTE_STALE";
    quoteSymbol?: string;
    omitQuoteSymbol?: boolean;
    quoteBid?: string;
    quoteAsk?: string;
    marginUnavailable?: boolean;
    requiredMargin?: string;
    spreadMarkupPoints?: string;
    adverseSlippagePoints?: string;
    failPositionAddition?: boolean;
    includeUnrelatedAccount?: boolean;
    newsRestricted?: boolean;
    purpose?: HydratedTradingAccount["purpose"];
    riskUnavailable?: boolean;
  } = {},
) {
  const events: string[] = [];
  const order = acceptedOrder(options.side);
  const hydratedAccount = {
    ...createHydratedAccountFixture("account-1"),
    purpose: options.purpose ?? "CHALLENGE",
    status: options.accountStatus ?? "ACTIVE",
    positions: [],
    pendingOrders: [],
    acceptedOrders: [order],
  } satisfies HydratedTradingAccount;
  const accounts: HydratedTradingAccount[] = [hydratedAccount];
  if (options.includeUnrelatedAccount) accounts.push(createHydratedAccountFixture("account-2"));
  const hotState = new ObservedHotState({ accounts, hydratedAt: NOW }, events);
  hotState.failPositionAddition = options.failPositionAddition ?? false;
  let serializerCalls = 0;
  let synchronizeCalls = 0;
  const runtime = {
    hotState,
    executeAcceptedTickAccountCommand<Result>(
      _capability: unknown,
      accountId: string,
      operation: (account: HydratedTradingAccount) => Promise<Result>,
    ) {
      return operation(hotState.requireAccount(accountId));
    },
    executeAccountCommand<Result>(
      accountId: string,
      operation: (account: HydratedTradingAccount) => Promise<Result>,
    ) {
      serializerCalls += 1;
      return operation(hotState.requireAccount(accountId));
    },
    executeReplaySafeAccountCommand<Result>(
      accountId: string,
      operation: (
        account: HydratedTradingAccount,
        assertReadyForNewCommand: () => void,
      ) => Promise<Result>,
    ) {
      return operation(hotState.requireAccount(accountId), () => undefined);
    },
    synchronizeMarketDataRequirements() {
      events.push("synchronize");
      synchronizeCalls += 1;
    },
    assertAccountReadyForNewExposure(accountId: string) {
      if (options.riskUnavailable === true)
        throw new EngineRuntimeUnavailableError(
          `Risk evidence unavailable for ${accountId}`,
          "ACCOUNT_RISK_UNAVAILABLE",
        );
    },
  };
  const persistence = new MemoryExecutionPersistence(events, order.side);
  const quoteChecks: string[] = [];
  const policyDecision: MarketExecutionPolicyDecision = options.marginUnavailable
    ? { available: false, reason: "REQUIRED_MARGIN_UNAVAILABLE" }
    : {
        available: true,
        policy: {
          maxOpenPositions: 10,
          hedgingRestricted: true,
          spreadMarkupPoints: options.spreadMarkupPoints ?? "2",
          adverseSlippagePoints: options.adverseSlippagePoints ?? "0.25",
          commission: "1.5",
          requiredMargin: options.requiredMargin ?? "500",
        },
      };
  let id = 0;
  const service = new MarketExecutionService({
    runtime,
    persistence,
    marketData: {
      requireTradableQuote(symbol) {
        events.push("quote");
        quoteChecks.push(symbol);
        if (options.quoteUnavailable !== undefined) {
          throw new TradableQuoteUnavailableError(symbol, options.quoteUnavailable);
        }
        const quote = {
          bid: options.quoteBid ?? "100",
          ask: options.quoteAsk ?? "101",
          providerId: "provider-1",
          providerTimestamp: "2026-09-06T11:59:59.900Z",
        };
        if (options.omitQuoteSymbol) {
          return quote as unknown as MarketExecutionQuote;
        }
        return { ...quote, symbol: options.quoteSymbol ?? symbol };
      },
    },
    policy: {
      resolveMarketExecutionPolicy: () => {
        events.push("policy");
        return policyDecision;
      },
    },
    clock: { now: () => new Date(NOW) } satisfies Clock,
    createId: () => `generated-${++id}`,
    ...(options.newsRestricted
      ? {
          newsWindow: {
            enforce: () =>
              Promise.reject(
                Object.assign(new Error("restricted"), {
                  code: "NEWS_RESTRICTED",
                  disposition: "WARNING",
                  accountId: "account-1",
                }),
              ),
          },
        }
      : {}),
  });
  return {
    service,
    persistence,
    hotState,
    order,
    quoteChecks,
    events,
    serializerCalls: () => serializerCalls,
    synchronizeCalls: () => synchronizeCalls,
  };
}

async function expectCode(promise: Promise<unknown>, code: string) {
  await expect(promise).rejects.toMatchObject({ name: "MarketExecutionError", code });
}

describe("MARKET execution application service", () => {
  it("rechecks the news window at authoritative execution time", async () => {
    const test = harness({ newsRestricted: true, purpose: "FUNDED" });
    await expectCode(
      test.service.execute({ accountId: "account-1", orderId: test.order.id }),
      "NEWS_RESTRICTED",
    );
    expect(test.persistence.inputs).toEqual([]);
    expect(test.hotState.getAcceptedOrder(test.order.id)).toEqual(test.order);
  });

  it("executes evaluations without invoking the funded news guard", async () => {
    const test = harness({ newsRestricted: true });
    await expect(
      test.service.execute({ accountId: "account-1", orderId: test.order.id }),
    ).resolves.toMatchObject({ outcome: "EXECUTED" });
  });

  it.each([
    ["BUY", "102", "102.25"],
    ["SELL", "99", "98.75"],
  ] as const)(
    "uses the executable %s side and applies adverse slippage",
    async (side, base, fill) => {
      const test = harness({ side });
      await expect(
        test.service.execute({ accountId: "account-1", orderId: test.order.id }),
      ).resolves.toMatchObject({ outcome: "EXECUTED", executionPrice: fill });
      expect(test.quoteChecks).toEqual(["NAS100"]);
      expect(test.persistence.inputs[0]).toMatchObject({
        rawProviderBid: "100",
        rawProviderAsk: "101",
        effectiveBid: "99",
        effectiveAsk: "102",
        baseExecutionPrice: base,
        executionPrice: fill,
        slippageCategory: "MARKET",
        requiredMargin: "500",
      });
    },
  );

  it.each(["CURRENT_FEED_QUOTE_MISSING", "QUOTE_STALE"] as const)(
    "requires a tradable exact-symbol quote before persistence: %s",
    async (quoteUnavailable) => {
      const test = harness({ quoteUnavailable });
      await expectCode(
        test.service.execute({ accountId: "account-1", orderId: test.order.id }),
        "FEED_UNAVAILABLE",
      );
      expect(test.quoteChecks).toEqual(["NAS100"]);
      expect(test.persistence.inputs).toEqual([]);
      expect(test.hotState.getAcceptedOrder(test.order.id)).toEqual(test.order);
      expect(test.hotState.positionCount).toBe(0);
    },
  );

  it("rejects a quote returned for a different symbol before policy or persistence", async () => {
    const test = harness({ quoteSymbol: "EURUSD" });
    await expectCode(
      test.service.execute({ accountId: "account-1", orderId: test.order.id }),
      "FEED_UNAVAILABLE",
    );
    expect(test.quoteChecks).toEqual(["NAS100"]);
    expect(test.persistence.inputs).toEqual([]);
    expect(test.events).toEqual(["quote"]);
    expect(test.hotState.addedPositions).toEqual([]);
    expect(test.hotState.getAcceptedOrder(test.order.id)).toEqual(test.order);
    expect(test.hotState.positionCount).toBe(0);
    expect(test.synchronizeCalls()).toBe(0);
  });

  it("fails closed for a malformed runtime quote missing its required symbol", async () => {
    const test = harness({ omitQuoteSymbol: true });
    await expectCode(
      test.service.execute({ accountId: "account-1", orderId: test.order.id }),
      "FEED_UNAVAILABLE",
    );
    expect(test.quoteChecks).toEqual(["NAS100"]);
    expect(test.persistence.inputs).toEqual([]);
    expect(test.events).toEqual(["quote"]);
    expect(test.hotState.addedPositions).toEqual([]);
    expect(test.hotState.getAcceptedOrder(test.order.id)).toEqual(test.order);
    expect(test.hotState.positionCount).toBe(0);
    expect(test.synchronizeCalls()).toBe(0);
  });

  it("fails closed when authoritative required margin is unavailable", async () => {
    const test = harness({ marginUnavailable: true });
    await expectCode(
      test.service.execute({ accountId: "account-1", orderId: test.order.id }),
      "MARGIN_UNAVAILABLE",
    );
    expect(test.persistence.inputs).toEqual([]);
    expect(test.hotState.getAcceptedOrder(test.order.id)).toEqual(test.order);
    expect(test.hotState.positionCount).toBe(0);
    expect(test.synchronizeCalls()).toBe(0);
    expect(test.events).toEqual(["quote", "policy"]);
  });

  it.each([
    ["BUY", "100", "101"],
    ["SELL", "99", "100"],
  ] as const)(
    "leaves an unmarketable triggered %s LIMIT retryable without persistence",
    async (side, quoteBid, quoteAsk) => {
      const test = harness({
        side,
        quoteBid,
        quoteAsk,
        spreadMarkupPoints: "0",
      });
      test.hotState.removeAcceptedOrder(test.order.id, test.order.tradingAccountId);
      const triggeredOrder = Object.freeze({
        ...test.order,
        orderType: "LIMIT" as const,
        requestedPrice: "100",
        version: 1n,
      });
      test.hotState.addTriggeredOrder(triggeredOrder);

      await expectCode(
        test.service.execute({ accountId: "account-1", orderId: triggeredOrder.id }),
        "LIMIT_UNMARKETABLE",
      );
      expect(test.persistence.inputs).toEqual([]);
      expect(test.hotState.getTriggeredOrder(triggeredOrder.id)).toEqual(triggeredOrder);
      expect(test.hotState.positionCount).toBe(0);
      expect(test.synchronizeCalls()).toBe(0);
      expect(test.events).toEqual(["remove-accepted", "quote", "policy"]);
    },
  );

  it.each([
    "0",
    "0000",
    "0000.00000000",
    "-1",
    "-0001",
    "1.000000001",
    "9999999999999999.999999999",
    "10000000000000000",
    "NaN",
    "malformed text",
    "+1",
    "1e2",
    "1E2",
    "1e-8",
  ])("rejects an available policy with unusable required margin %s", async (requiredMargin) => {
    const test = harness({ requiredMargin });
    await expectCode(
      test.service.execute({ accountId: "account-1", orderId: test.order.id }),
      "MARGIN_UNAVAILABLE",
    );
    expect(test.persistence.inputs).toEqual([]);
    expect(test.hotState.addedPositions).toEqual([]);
    expect(test.hotState.getAcceptedOrder(test.order.id)).toEqual(test.order);
    expect(test.hotState.positionCount).toBe(0);
    expect(test.synchronizeCalls()).toBe(0);
    expect(test.events).toEqual(["quote", "policy"]);
  });

  it.each([
    ["0.00000001", "0.00000001"],
    ["1", "1"],
    ["1.0", "1"],
    ["1.2300", "1.23"],
    ["1.00000000", "1"],
    ["0001", "1"],
    ["000123", "123"],
    ["0001.2300", "1.23"],
    ["0000001.23000000", "1.23"],
    ["0000.00000001", "0.00000001"],
    ["9999999999999999.99999999", "9999999999999999.99999999"],
  ])("accepts numeric(24,8) required margin %s", async (requiredMargin, normalizedMargin) => {
    const test = harness({ requiredMargin });

    await expect(
      test.service.execute({ accountId: "account-1", orderId: test.order.id }),
    ).resolves.toMatchObject({ outcome: "EXECUTED" });
    expect(test.persistence.inputs).toHaveLength(1);
    expect(test.persistence.inputs[0]?.requiredMargin).toBe(normalizedMargin);
  });

  it("preserves large canonical pricing values without Number conversion", async () => {
    const test = harness({
      quoteBid: "1234567890123456.1234567",
      quoteAsk: "1234567890123456.12345672",
      spreadMarkupPoints: "0.00000002",
      adverseSlippagePoints: "0.00000001",
    });

    await expect(
      test.service.execute({ accountId: "account-1", orderId: test.order.id }),
    ).resolves.toMatchObject({
      outcome: "EXECUTED",
      executionPrice: "1234567890123456.12345674",
    });
    expect(test.persistence.inputs[0]).toMatchObject({
      rawProviderBid: "1234567890123456.1234567",
      rawProviderAsk: "1234567890123456.12345672",
      effectiveBid: "1234567890123456.12345669",
      effectiveAsk: "1234567890123456.12345673",
      baseExecutionPrice: "1234567890123456.12345673",
      executionPrice: "1234567890123456.12345674",
    });
  });

  it("mutates accepted-order and position hot state only after durable success", async () => {
    const test = harness({ includeUnrelatedAccount: true });
    const sameSymbolPending = Object.freeze({
      id: "pending-same-symbol",
      tradingAccountId: "account-1",
      orderType: "LIMIT" as const,
      side: "BUY" as const,
      symbol: "NAS100",
      requestedVolume: "1",
      requestedPrice: "99",
      stopLoss: null,
      takeProfit: null,
      version: 0n,
    });
    test.hotState.addPendingOrder(sameSymbolPending);
    const unrelatedAccount = test.hotState.requireAccount("account-2");
    const result = await test.service.execute({ accountId: "account-1", orderId: test.order.id });
    expect(result).toMatchObject({
      outcome: "EXECUTED",
      orderId: test.order.id,
      executionId: "generated-1",
      positionId: "generated-2",
      executedAt: NOW,
    });
    expect(test.hotState.acceptedOrderCount).toBe(0);
    expect(test.hotState.positionCount).toBe(2);
    expect(test.hotState.requireAccount("account-1").positions[0]).toMatchObject({
      id: "generated-2",
      entryPrice: "102.25",
    });
    expect(test.hotState.addedPositions[0]).toEqual(test.persistence.lastPosition);
    expect(test.hotState.pendingOrdersForSymbol("NAS100")).toEqual([sameSymbolPending]);
    expect(test.hotState.symbols).toContain("NAS100");
    expect(test.hotState.requireAccount("account-2")).toBe(unrelatedAccount);
    expect(test.events).toEqual([
      "quote",
      "policy",
      "persist",
      "add-position",
      "remove-accepted",
      "synchronize",
    ]);
    expect(test.synchronizeCalls()).toBe(1);
  });

  it("leaves hot state unchanged when persistence fails", async () => {
    const test = harness();
    test.persistence.fail = true;
    await expectCode(
      test.service.execute({ accountId: "account-1", orderId: test.order.id }),
      "PERSISTENCE_FAILURE",
    );
    expect(test.hotState.getAcceptedOrder(test.order.id)).toEqual(test.order);
    expect(test.hotState.positionCount).toBe(0);
    expect(test.synchronizeCalls()).toBe(0);
    expect(test.events).toEqual(["quote", "policy", "persist"]);
  });

  it("surfaces post-commit hot-state failure without another persistence attempt", async () => {
    const test = harness({ failPositionAddition: true });
    await expectCode(
      test.service.execute({ accountId: "account-1", orderId: test.order.id }),
      "ENGINE_UNAVAILABLE",
    );
    expect(test.persistence.inputs).toHaveLength(1);
    expect(test.events).toEqual(["quote", "policy", "persist", "add-position"]);
    expect(test.hotState.getAcceptedOrder(test.order.id)).toEqual(test.order);
    expect(test.hotState.positionCount).toBe(0);
    expect(test.synchronizeCalls()).toBe(0);
  });

  it("reconciles the existing durable position for an already-filled order", async () => {
    const test = harness();
    test.persistence.outcome = "ALREADY_FILLED";
    await expect(
      test.service.execute({ accountId: "account-1", orderId: test.order.id }),
    ).resolves.toEqual({ outcome: "ALREADY_PROCESSED", orderId: test.order.id });
    expect(test.hotState.getAcceptedOrder(test.order.id)).toBeUndefined();
    expect(test.hotState.positionCount).toBe(1);
    expect(test.hotState.requireAccount("account-1").positions[0]).toMatchObject({
      id: "durable-position",
      entryPrice: "99",
    });
    expect(test.persistence.inputs).toHaveLength(1);
    expect(test.events).toEqual([
      "quote",
      "policy",
      "persist",
      "add-position",
      "remove-accepted",
      "synchronize",
    ]);
    expect(test.synchronizeCalls()).toBe(1);
  });

  it("uses the per-account serializer and re-checks account execution state", async () => {
    const active = harness();
    await active.service.execute({ accountId: "account-1", orderId: active.order.id });
    expect(active.serializerCalls()).toBe(1);

    for (const accountStatus of ["LOCKED", "BREACH_PROCESSING"] as const) {
      const inactive = harness({ accountStatus });
      await expectCode(
        inactive.service.execute({ accountId: "account-1", orderId: inactive.order.id }),
        "ACCOUNT_NOT_ACTIVE",
      );
      expect(inactive.serializerCalls()).toBe(1);
      expect(inactive.quoteChecks).toEqual([]);
      expect(inactive.persistence.inputs).toEqual([]);
    }
  });

  it("refuses a fill before quote, policy or persistence while account risk is unavailable", async () => {
    const test = harness({ riskUnavailable: true });
    await expectCode(
      test.service.execute({ accountId: "account-1", orderId: test.order.id }),
      "ENGINE_UNAVAILABLE",
    );
    expect(test.quoteChecks).toEqual([]);
    expect(test.persistence.inputs).toEqual([]);
    expect(test.hotState.getAcceptedOrder(test.order.id)).toBeDefined();
  });

  it("normalizes unknown failures without leaking mutation", async () => {
    const test = harness();
    test.persistence.outcome = "STATUS_MISMATCH";
    await expectCode(
      test.service.execute({ accountId: "account-1", orderId: test.order.id }),
      "EXECUTION_REJECTED",
    );
    expect(test.hotState.getAcceptedOrder(test.order.id)).toEqual(test.order);
  });

  it("maps the transaction's execution-time account rejection without hot mutation", async () => {
    const test = harness();
    test.persistence.outcome = "ACCOUNT_INACTIVE";
    await expectCode(
      test.service.execute({ accountId: "account-1", orderId: test.order.id }),
      "ACCOUNT_NOT_ACTIVE",
    );
    expect(test.persistence.inputs).toHaveLength(1);
    expect(test.hotState.getAcceptedOrder(test.order.id)).toEqual(test.order);
    expect(test.hotState.positionCount).toBe(0);
    expect(test.synchronizeCalls()).toBe(0);
  });
});
