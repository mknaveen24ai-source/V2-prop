import { describe, expect, it } from "vitest";
import { createHydratedAccountFixture as account } from "./engine-hot-state.fixture.js";
import { EngineHotState, EngineHotStateError } from "./index.js";

describe("Engine hot state", () => {
  it("rebuilds account, position, pending-order, accepted-order and symbol indexes", () => {
    const first = account("account-1");
    const accepted = {
      id: "accepted-account-1",
      tradingAccountId: "account-1",
      orderType: "MARKET" as const,
      side: "BUY" as const,
      symbol: "NAS100",
      requestedVolume: "1",
      requestedPrice: null,
      stopLoss: null,
      takeProfit: null,
      version: 0n,
    };
    const state = new EngineHotState({
      accounts: [{ ...first, acceptedOrders: [accepted] }, account("account-2")],
      hydratedAt: new Date("2026-09-02T00:00:00.000Z"),
    });

    expect(state.accountCount).toBe(2);
    expect(state.positionCount).toBe(2);
    expect(state.pendingOrderCount).toBe(2);
    expect(state.acceptedOrderCount).toBe(1);
    expect(state.symbols).toEqual(["EURUSD", "GBPUSD", "NAS100"]);
    expect(state.accountIdForPosition("position-account-1")).toBe("account-1");
    expect(state.accountIdForPendingOrder("order-account-2")).toBe("account-2");
    expect(state.pendingOrdersForAccount("account-1")).toHaveLength(1);
    expect(state.pendingOrdersForSymbol("GBPUSD")).toHaveLength(2);
    expect(state.getAcceptedOrder(accepted.id)).toEqual(accepted);
    expect(state.acceptedOrdersForAccount("account-1")).toEqual([accepted]);
    expect(state.acceptedOrdersForSymbol("NAS100")).toEqual([accepted]);
    expect(state.outstandingAcceptedOrders()).toEqual([accepted]);
    expect(state.accountIdsForSymbol("EURUSD")).toEqual(["account-1", "account-2"]);
  });

  it("keeps a symbol required while any pending, accepted or position reference remains", () => {
    const hydrated = { ...account("account-1"), positions: [], pendingOrders: [], acceptedOrders: [] };
    const state = new EngineHotState({ accounts: [hydrated], hydratedAt: new Date() });
    const accepted = {
      id: "accepted-order",
      tradingAccountId: "account-1",
      orderType: "MARKET" as const,
      side: "BUY" as const,
      symbol: "EURUSD",
      requestedVolume: "1",
      requestedPrice: null,
      stopLoss: null,
      takeProfit: null,
      version: 0n,
    };
    const pending = {
      id: "pending-order",
      tradingAccountId: "account-1",
      orderType: "LIMIT" as const,
      side: "SELL" as const,
      symbol: "EURUSD",
      requestedVolume: "1",
      requestedPrice: "1.2",
      stopLoss: null,
      takeProfit: null,
      version: 0n,
    };

    state.addAcceptedOrder(accepted);
    state.addAcceptedOrder(accepted);
    state.addPendingOrder(pending);
    expect(state.acceptedOrderCount).toBe(1);
    expect(state.symbols).toEqual(["EURUSD"]);

    state.removePendingOrder(pending.id, "account-1");
    expect(state.pendingOrderCount).toBe(0);
    expect(state.acceptedOrdersForSymbol("EURUSD")).toEqual([accepted]);
    expect(state.symbols).toEqual(["EURUSD"]);

    const positionAndAccepted = new EngineHotState({
      accounts: [
        {
          ...account("account-1"),
          pendingOrders: [],
          acceptedOrders: [accepted],
        },
      ],
      hydratedAt: new Date(),
    });
    expect(positionAndAccepted.acceptedOrdersForSymbol("EURUSD")).toEqual([accepted]);
    expect(positionAndAccepted.accountIdsForSymbol("EURUSD")).toEqual(["account-1"]);
    expect(positionAndAccepted.symbols).toEqual(["EURUSD"]);
  });

  it("adds and removes pending orders in the hydrated account and symbol indexes", () => {
    const hydrated = { ...account("account-1"), positions: [], pendingOrders: [] };
    const state = new EngineHotState({ accounts: [hydrated], hydratedAt: new Date() });
    const pending = {
      id: "new-order",
      tradingAccountId: "account-1",
      orderType: "LIMIT" as const,
      side: "BUY" as const,
      symbol: "NAS100",
      requestedVolume: "1",
      requestedPrice: "20000",
      stopLoss: null,
      takeProfit: null,
      version: 0n,
    };

    state.addPendingOrder(pending);
    state.addPendingOrder(pending);
    expect(state.pendingOrderCount).toBe(1);
    expect(state.pendingOrdersForAccount("account-1")).toEqual([pending]);
    expect(state.pendingOrdersForSymbol("NAS100")).toEqual([pending]);
    expect(state.symbols).toEqual(["NAS100"]);

    expect(state.removePendingOrder("new-order", "account-1")).toEqual(pending);
    expect(state.removePendingOrder("new-order", "account-1")).toBeUndefined();
    expect(state.pendingOrderCount).toBe(0);
    expect(state.requireAccount("account-1").pendingOrders).toEqual([]);
    expect(state.symbols).toEqual([]);
  });

  it("rejects duplicate ownership and unknown account access", () => {
    try {
      new EngineHotState({
        accounts: [account("duplicate"), account("duplicate")],
        hydratedAt: new Date(),
      });
      expect.fail("duplicate ownership should fail");
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(EngineHotStateError);
      expect((error as EngineHotStateError).code).toBe("DUPLICATE_ACCOUNT_OWNER");
    }

    const state = new EngineHotState({ accounts: [], hydratedAt: new Date() });
    try {
      state.requireAccount("missing");
      expect.fail("unknown account access should fail");
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(EngineHotStateError);
      expect((error as EngineHotStateError).code).toBe("ACCOUNT_NOT_OWNED");
    }
  });
});
