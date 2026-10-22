import { createLaunchSymbolRegistry, MockMarketDataProvider } from "@propfirm/providers";
import { describe, expect, it } from "vitest";
import { EngineMarketData, QuoteStore } from "../../market-data/index.js";
import { EngineRuntime } from "../../runtime/application/index.js";
import { createHydratedAccountFixture } from "../../runtime/domain/engine-hot-state.fixture.js";
import { MarketExecutionService } from "./execution-service.js";
import { InternalExecutionPolicy } from "./internal-execution-policy.js";
import { ExecutionRecoveryService } from "./execution-recovery-service.js";
import { PendingTriggerService } from "./pending-trigger-service.js";
import type { PersistOpeningExecutionInput } from "./ports.js";
import type { OrderRecord } from "../domain/index.js";

const NOW = new Date("2026-09-10T12:00:00Z");

function pipeline(
  symbol: string,
  type: "MARKET" | "LIMIT" | "STOP" = "MARKET",
  options: Readonly<{
    executionPolicyAvailable?: boolean;
    initialStatus?: "PENDING" | "TRIGGERED";
  }> = {},
) {
  let now = new Date(NOW);
  let executionPolicyAvailable = options.executionPolicyAvailable ?? true;
  const initialStatus = type === "MARKET" ? "ACCEPTED" : (options.initialStatus ?? "PENDING");
  const clock = { now: () => new Date(now) };
  const provider = new MockMarketDataProvider();
  const registry = createLaunchSymbolRegistry();
  const inputs: PersistOpeningExecutionInput[] = [];
  let triggerCount = 0;
  const order: OrderRecord = {
    id: "order-1",
    accountId: "account-1",
    clientCommandId: "command-1",
    orderType: type,
    side: "BUY",
    symbol,
    requestedVolume: "1",
    requestedPrice: type === "MARKET" ? null : "100",
    stopLoss: null,
    takeProfit: null,
    status: initialStatus,
    createdAt: NOW,
    activatedAt: null,
    triggeredAt: null,
    filledAt: null,
    cancelledAt: null,
    rejectedAt: null,
    rejectionCode: null,
    version: initialStatus === "TRIGGERED" ? 1n : 0n,
  };
  const hotOrder = {
    id: order.id,
    tradingAccountId: order.accountId,
    side: order.side,
    symbol,
    requestedVolume: order.requestedVolume,
    stopLoss: null,
    takeProfit: null,
    version: initialStatus === "TRIGGERED" ? 1n : 0n,
  };
  const marketData = new EngineMarketData({
    provider,
    registry,
    configuredCanonicalSymbols: registry.entries.map((entry) => entry.canonicalSymbol),
    quoteStore: new QuoteStore({
      canonicalSymbols: registry.entries.map((entry) => entry.canonicalSymbol),
      staleAfterMillisecondsBySymbol: Object.fromEntries(
        registry.entries.map((entry) => [entry.canonicalSymbol, 30_000]),
      ),
      futureToleranceMilliseconds: 5000,
      maximumSpreadBasisPoints: "1000",
      maximumJumpBasisPoints: "1000",
    }),
    clock,
    initialRetryMilliseconds: 1000,
    maximumRetryMilliseconds: 30000,
    onAcceptedTick: async (quote, capability) => {
      await triggers.onAcceptedTick(quote, capability);
      await recovery.recoverAcceptedTick(quote.symbol, capability);
    },
  });
  const runtime = new EngineRuntime(
    "execution-pipeline",
    {
      load: () =>
        Promise.resolve({
          accounts: [
            {
              ...createHydratedAccountFixture("account-1", NOW.toISOString().slice(0, 10)),
              positions: [],
              acceptedOrders:
                type === "MARKET"
                  ? [{ ...hotOrder, orderType: "MARKET", requestedPrice: null }]
                  : [],
              pendingOrders:
                type !== "MARKET" && initialStatus === "PENDING"
                  ? [{ ...hotOrder, orderType: type, requestedPrice: "100" }]
                  : [],
              triggeredOrders:
                type !== "MARKET" && initialStatus === "TRIGGERED"
                  ? [{ ...hotOrder, orderType: type, requestedPrice: "100" }]
                  : [],
            },
          ],
          hydratedAt: NOW,
        }),
      ping: () => Promise.resolve(true),
    },
    { acquire: () => Promise.resolve(true), release: () => Promise.resolve() },
    marketData,

    { now: () => new Date(NOW) },
  );
  let nextId = 0;
  const internalPolicy = new InternalExecutionPolicy(marketData, {
    spreadMarkupPoints: "0",
    adverseSlippagePoints: "0.25",
    commission: "0",
  });
  const service = new MarketExecutionService({
    runtime,
    marketData,
    policy: {
      resolveMarketExecutionPolicy: (account, executableOrder, quote) =>
        executionPolicyAvailable
          ? internalPolicy.resolveMarketExecutionPolicy(account, executableOrder, quote)
          : { available: false, reason: "REQUIRED_MARGIN_UNAVAILABLE" },
    },
    clock,
    createId: () => `id-${++nextId}`,
    persistence: {
      persistOpeningExecution: (input) => {
        inputs.push(input);
        return Promise.resolve({
          outcome: "FILLED",
          order: { ...order, status: "FILLED", filledAt: clock.now(), version: 2n },
          position: {
            id: input.positionId,
            tradingAccountId: order.accountId,
            symbol,
            side: "BUY",
            initialVolume: "1",
            openVolume: "1",
            entryPrice: input.executionPrice,
            requiredMargin: input.requiredMargin,
            stopLoss: null,
            takeProfit: null,
            status: "OPEN",
            openedAt: clock.now(),
            version: 0n,
          },
        });
      },
    },
  });
  const recovery = new ExecutionRecoveryService({ runtime, executionService: service });
  const triggers = new PendingTriggerService({
    runtime,
    clock,
    persistence: {
      triggerPending: () => {
        triggerCount += 1;
        return Promise.resolve({
          outcome: "TRIGGERED",
          order: { ...order, status: "TRIGGERED", triggeredAt: clock.now(), version: 1n },
        });
      },
    },
  });
  recovery.start();
  return {
    runtime,
    marketData,
    inputs,
    triggerCount: () => triggerCount,
    setExecutionPolicyAvailable: (available: boolean) => {
      executionPolicyAvailable = available;
    },
    advance: (milliseconds: number) => {
      now = new Date(now.getTime() + milliseconds);
    },
    emit: async (tickSymbol: string, bid: string, ask: string) => {
      await provider.emitTick({
        symbol: tickSymbol,
        rawSymbol: tickSymbol,
        bid,
        ask,
        providerTimestamp: now.toISOString(),
        receivedTimestamp: now.toISOString(),
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
    },
  };
}

describe("production policy and execution through accepted canonical ticks", () => {
  it.each(["MARKET", "LIMIT", "STOP"] as const)(
    "executes %s on the first qualifying quote through the common path",
    async (type) => {
      const test = pipeline("US30", type);
      try {
        await test.runtime.start();
        await test.emit("US30", type === "LIMIT" ? "98" : "100", type === "LIMIT" ? "99" : "101");
        expect(test.inputs).toHaveLength(1);
        expect(test.inputs[0]).toMatchObject({
          expectedOrderStatus: type === "MARKET" ? "ACCEPTED" : "TRIGGERED",
          executionPrice: type === "LIMIT" ? "99.25" : "101.25",
        });
        expect(test.triggerCount()).toBe(type === "MARKET" ? 0 : 1);
        expect(test.runtime.hotState?.positionCount).toBe(1);
        expect(test.runtime.hotState?.outstandingTriggeredOrders()).toHaveLength(0);
        expect(test.marketData.status().statistics.processingFailures).toBe(0);
      } finally {
        await test.runtime.stop();
      }
    },
  );

  it("performs zero persistence when a required conversion is missing, then retries with fresh authority", async () => {
    const test = pipeline("EURGBP");
    try {
      await test.runtime.start();
      await test.emit("EURGBP", "0.8", "0.8001");
      expect(test.inputs).toHaveLength(0);
      await test.emit("EURUSD", "1.2", "1.2001");
      await test.emit("EURGBP", "0.8001", "0.8002");
      // The margin conversion is fresh, but the new position's P&L conversion is not yet.
      expect(test.inputs).toHaveLength(0);
      await test.emit("GBPUSD", "1.3", "1.3001");
      await test.emit("EURGBP", "0.8002", "0.8003");
      expect(test.inputs).toHaveLength(1);
      expect(test.inputs[0]?.requiredMargin).toBe("4000");
    } finally {
      await test.runtime.stop();
    }
  });

  it("performs zero persistence for a stale cross-rate even when the execution quote is fresh", async () => {
    const test = pipeline("GER40");
    try {
      await test.runtime.start();
      await test.emit("EURUSD", "1.2", "1.2001");
      test.advance(30_001);
      await test.emit("GER40", "19999", "20000");
      expect(test.inputs).toHaveLength(0);
      expect(test.runtime.hotState?.outstandingAcceptedOrders()).toHaveLength(1);
    } finally {
      await test.runtime.stop();
    }
  });

  it("keeps a triggered LIMIT retryable until concurrent marketable ticks execute it once", async () => {
    const test = pipeline("US30", "LIMIT", { executionPolicyAvailable: false });
    try {
      await test.runtime.start();
      await test.emit("US30", "98", "99");
      expect(test.triggerCount()).toBe(1);
      expect(test.inputs).toHaveLength(0);
      expect(test.runtime.hotState?.outstandingTriggeredOrders()).toHaveLength(1);

      test.setExecutionPolicyAvailable(true);
      await test.emit("US30", "100", "101");
      await test.emit("US30", "100.5", "101.5");
      expect(test.inputs).toHaveLength(0);
      expect(test.runtime.hotState?.outstandingTriggeredOrders()).toHaveLength(1);

      const firstRetry = test.emit("US30", "98.5", "99.5");
      test.advance(1);
      const concurrentRetry = test.emit("US30", "98.75", "99.75");
      await Promise.all([firstRetry, concurrentRetry]);
      expect(test.inputs).toHaveLength(1);
      expect(test.inputs[0]).toMatchObject({
        expectedOrderStatus: "TRIGGERED",
      });
      expect(["99.5", "99.75"]).toContain(test.inputs[0]?.baseExecutionPrice);
      expect(["99.75", "100"]).toContain(test.inputs[0]?.executionPrice);
      expect(test.runtime.hotState?.outstandingTriggeredOrders()).toHaveLength(0);
      expect(test.runtime.hotState?.positionCount).toBe(1);
    } finally {
      await test.runtime.stop();
    }
  });

  it("recovers a restarted unmarketable triggered LIMIT exactly once after re-entry", async () => {
    const test = pipeline("US30", "LIMIT", { initialStatus: "TRIGGERED" });
    try {
      await test.runtime.start();
      await test.emit("US30", "100", "101");
      expect(test.inputs).toHaveLength(0);
      expect(test.triggerCount()).toBe(0);
      expect(test.runtime.hotState?.outstandingTriggeredOrders()).toHaveLength(1);

      await test.emit("US30", "98.5", "99.5");
      await test.emit("US30", "98.75", "99.75");
      expect(test.inputs).toHaveLength(1);
      expect(test.runtime.hotState?.outstandingTriggeredOrders()).toHaveLength(0);
      expect(test.runtime.hotState?.positionCount).toBe(1);
    } finally {
      await test.runtime.stop();
    }
  });
});
