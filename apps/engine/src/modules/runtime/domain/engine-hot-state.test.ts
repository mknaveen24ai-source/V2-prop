import { describe, expect, it } from "vitest";
import { createHydratedAccountFixture as account } from "./engine-hot-state.fixture.js";
import {
  EngineHotState,
  EngineHotStateError,
  type HydratedAcceptedOrder,
  type HydratedPendingOrder,
  type HydratedPosition,
} from "./index.js";

function emptyAccount(id: string) {
  return { ...account(id), positions: [], pendingOrders: [], acceptedOrders: [] };
}

function position(id: string, tradingAccountId = "account-1", symbol = "EURUSD"): HydratedPosition {
  return {
    ...account(tradingAccountId).positions[0]!,
    id,
    tradingAccountId,
    symbol,
  };
}

function acceptedOrder(
  id: string,
  tradingAccountId = "account-1",
  symbol = "EURUSD",
): HydratedAcceptedOrder {
  return {
    id,
    tradingAccountId,
    orderType: "MARKET",
    side: "BUY",
    symbol,
    requestedVolume: "1",
    requestedPrice: null,
    stopLoss: null,
    takeProfit: null,
    version: 0n,
  };
}

function pendingOrder(
  id: string,
  tradingAccountId = "account-1",
  symbol = "EURUSD",
): HydratedPendingOrder {
  return {
    id,
    tradingAccountId,
    orderType: "LIMIT",
    side: "BUY",
    symbol,
    requestedVolume: "1",
    requestedPrice: "1",
    stopLoss: null,
    takeProfit: null,
    version: 0n,
  };
}

describe("Engine hot state", () => {
  it("rebuilds and maintains position-only live-risk dependencies", () => {
    const eurGbp = position("eur-gbp", "account-1", "EURGBP");
    const usdJpy = position("usd-jpy", "account-2", "USDJPY");
    const state = new EngineHotState({
      accounts: [
        { ...emptyAccount("account-1"), positions: [eurGbp] },
        { ...emptyAccount("account-2"), positions: [usdJpy] },
      ],
      hydratedAt: new Date(),
    });

    expect(state.riskAccountIdsForSymbol("EURGBP")).toEqual(["account-1"]);
    expect(state.riskAccountIdsForSymbol("GBPUSD")).toEqual(["account-1"]);
    expect(state.riskAccountIdsForSymbol("USDJPY")).toEqual(["account-2"]);
    expect(state.symbols).toEqual(["EURGBP", "GBPUSD", "USDJPY"]);

    const ger40 = position("ger40", "account-1", "GER40");
    state.addPosition(ger40);
    state.addPosition({ ...ger40 });
    expect(state.riskAccountIdsForSymbol("GER40")).toEqual(["account-1"]);
    expect(state.riskAccountIdsForSymbol("EURUSD")).toEqual(["account-1"]);

    state.updatePosition({ ...eurGbp, symbol: "JP225", version: 1n });
    expect(state.riskAccountIdsForSymbol("EURGBP")).toEqual([]);
    expect(state.riskAccountIdsForSymbol("GBPUSD")).toEqual([]);
    expect(state.riskAccountIdsForSymbol("JP225")).toEqual(["account-1"]);
    expect(state.riskAccountIdsForSymbol("USDJPY")).toEqual(["account-1", "account-2"]);

    expect(state.removePosition(ger40.id, "account-1")).toEqual(ger40);
    expect(state.riskAccountIdsForSymbol("GER40")).toEqual([]);
    expect(state.riskAccountIdsForSymbol("EURUSD")).toEqual([]);
  });

  it("updates live account values and durable status without disturbing ownership indexes", () => {
    const state = new EngineHotState({
      accounts: [account("account-1")],
      hydratedAt: new Date(),
    });

    expect(state.accountIdsForUser("user-account-1")).toEqual(["account-1"]);
    const risk = state.updateAccountRiskSnapshot(
      "account-1",
      {
        floatingPnl: "-1500.25",
        equity: "98600.75",
        usedMargin: "1000",
        freeMargin: "97600.75",
      },
      new Date("2026-09-03T12:00:00.000Z"),
    );
    expect(risk).toMatchObject({
      floatingPnlSnapshot: "-1500.25",
      equitySnapshot: "98600.75",
      usedMarginSnapshot: "1000",
      freeMarginSnapshot: "97600.75",
      riskAvailability: "AVAILABLE",
      riskAsOf: "2026-09-03T12:00:00.000Z",
    });
    expect(Object.isFrozen(risk)).toBe(true);

    const breached = state.updateAccountStatus("account-1", "BREACH_PROCESSING", 3n);
    expect(breached).toMatchObject({ status: "BREACH_PROCESSING", version: 3n });
    expect(state.accountIdsForUser("user-account-1")).toEqual(["account-1"]);
    expect(state.riskAccountIdsForSymbol("EURUSD")).toEqual(["account-1"]);
  });

  it("adds positions idempotently without destroying indexes or counts", () => {
    const hydrated = emptyAccount("account-1");
    const state = new EngineHotState({ accounts: [hydrated], hydratedAt: new Date() });
    const first = position("position-1", "account-1", "USDJPY");
    const second = position("position-2", "account-1", "USDJPY");
    const third = position("position-3", "account-1", "AUDUSD");

    state.addPosition(first);
    state.addPosition({ ...first });
    expect(state.positionCount).toBe(1);
    expect(state.requireAccount("account-1").positions).toEqual([first]);

    state.addPosition(second);
    state.addPosition(third);
    expect(state.positionCount).toBe(3);
    expect(state.requireAccount("account-1").positions).toEqual([first, second, third]);
    expect(Object.isFrozen(state.requireAccount("account-1").positions)).toBe(true);
    expect(state.accountIdForPosition("position-1")).toBe("account-1");
    expect(state.accountIdsForSymbol("USDJPY")).toEqual(["account-1"]);
    expect(state.symbols).toEqual(["AUDUSD", "USDJPY"]);
  });

  it("rejects a conflicting Position ID without corrupting hot state", () => {
    const state = new EngineHotState({
      accounts: [emptyAccount("account-1")],
      hydratedAt: new Date(),
    });
    const original = position("position-1");
    state.addPosition(original);

    try {
      state.addPosition({ ...original, openVolume: "2" });
      expect.fail("conflicting Position state should fail");
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(EngineHotStateError);
      expect((error as EngineHotStateError).code).toBe("DUPLICATE_POSITION");
    }

    expect(state.positionCount).toBe(1);
    expect(state.requireAccount("account-1").positions).toEqual([original]);
    expect(state.accountIdsForSymbol("EURUSD")).toEqual(["account-1"]);
  });

  it("owns an immutable Position copy so caller mutation cannot desynchronize indexes", () => {
    const state = new EngineHotState({
      accounts: [emptyAccount("account-1")],
      hydratedAt: new Date(),
    });
    const callerOwnedPosition = { ...position("position-1") };
    state.addPosition(callerOwnedPosition);

    callerOwnedPosition.symbol = "GBPUSD";

    const storedPosition = state.requireAccount("account-1").positions[0]!;
    expect(storedPosition).not.toBe(callerOwnedPosition);
    expect(Object.isFrozen(storedPosition)).toBe(true);
    expect(storedPosition.symbol).toBe("EURUSD");
    expect(state.positionCount).toBe(1);
    expect(state.accountIdForPosition("position-1")).toBe("account-1");
    expect(state.accountIdsForSymbol("EURUSD")).toEqual(["account-1"]);
    expect(state.accountIdsForSymbol("GBPUSD")).toEqual([]);
    expect(state.symbols).toEqual(["EURUSD"]);
  });

  it("preserves pending-order state after an ownership-mismatch removal", () => {
    const state = new EngineHotState({
      accounts: [emptyAccount("account-1"), emptyAccount("account-2")],
      hydratedAt: new Date(),
    });
    const pending = pendingOrder("pending", "account-1", "NAS100");
    state.addPendingOrder(pending);

    try {
      state.removePendingOrder(pending.id, "account-2");
      expect.fail("pending-order ownership mismatch should fail");
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(EngineHotStateError);
      expect((error as EngineHotStateError).code).toBe("PENDING_ORDER_ACCOUNT_MISMATCH");
    }

    expect(state.getPendingOrder(pending.id)).toEqual(pending);
    expect(state.pendingOrderCount).toBe(1);
    expect(state.pendingOrdersForAccount("account-1")).toEqual([pending]);
    expect(state.pendingOrdersForAccount("account-2")).toEqual([]);
    expect(state.pendingOrdersForSymbol("NAS100")).toEqual([pending]);
    expect(state.accountIdsForSymbol("NAS100")).toEqual(["account-1"]);
    expect(state.symbols).toEqual(["NAS100"]);
  });

  it("removes accepted orders from every index exactly once", () => {
    const hydrated = emptyAccount("account-1");
    const state = new EngineHotState({ accounts: [hydrated], hydratedAt: new Date() });
    const first = acceptedOrder("accepted-1");
    const second = acceptedOrder("accepted-2");
    state.addAcceptedOrder(first);
    state.addAcceptedOrder(second);

    try {
      state.removeAcceptedOrder(first.id, "wrong-account");
      expect.fail("accepted-order ownership mismatch should fail");
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(EngineHotStateError);
      expect((error as EngineHotStateError).code).toBe("ACCEPTED_ORDER_ACCOUNT_MISMATCH");
    }
    expect(state.acceptedOrderCount).toBe(2);

    expect(state.removeAcceptedOrder(first.id, "account-1")).toEqual(first);
    expect(state.getAcceptedOrder(first.id)).toBeUndefined();
    expect(state.acceptedOrderCount).toBe(1);
    expect(state.acceptedOrdersForAccount("account-1")).toEqual([second]);
    expect(state.acceptedOrdersForSymbol("EURUSD")).toEqual([second]);
    expect(state.symbols).toEqual(["EURUSD"]);

    expect(state.removeAcceptedOrder(second.id)).toEqual(second);
    expect(state.removeAcceptedOrder(second.id)).toBeUndefined();
    expect(state.acceptedOrderCount).toBe(0);
    expect(state.acceptedOrdersForAccount("account-1")).toEqual([]);
    expect(state.acceptedOrdersForSymbol("EURUSD")).toEqual([]);
    expect(state.requireAccount("account-1").acceptedOrders).toEqual([]);
    expect(state.symbols).toEqual([]);
  });

  it("preserves a required symbol through mixed Position, pending and accepted state", () => {
    const state = new EngineHotState({
      accounts: [emptyAccount("account-1")],
      hydratedAt: new Date(),
    });
    const accepted = acceptedOrder("accepted");
    const pending = pendingOrder("pending");
    const openPosition = position("position");
    state.addAcceptedOrder(accepted);
    state.addPendingOrder(pending);
    state.addPosition(openPosition);

    expect(state.positionCount).toBe(1);
    expect(state.pendingOrderCount).toBe(1);
    expect(state.acceptedOrderCount).toBe(1);
    expect(state.removeAcceptedOrder(accepted.id, "account-1")).toEqual(accepted);
    expect(state.symbols).toEqual(["EURUSD"]);
    expect(state.accountIdsForSymbol("EURUSD")).toEqual(["account-1"]);

    state.removePendingOrder(pending.id, "account-1");
    expect(state.positionCount).toBe(1);
    expect(state.pendingOrderCount).toBe(0);
    expect(state.acceptedOrderCount).toBe(0);
    expect(state.symbols).toEqual(["EURUSD"]);
  });

  it("removes only one account's final reference to a shared symbol", () => {
    const state = new EngineHotState({
      accounts: [emptyAccount("account-1"), emptyAccount("account-2")],
      hydratedAt: new Date(),
    });
    const accepted = acceptedOrder("accepted", "account-1");
    const openPosition = position("position", "account-2");
    state.addAcceptedOrder(accepted);
    state.addPosition(openPosition);

    state.removeAcceptedOrder(accepted.id, "account-1");

    expect(state.accountIdsForSymbol("EURUSD")).toEqual(["account-2"]);
    expect(state.symbols).toEqual(["EURUSD"]);
    expect(state.requireAccount("account-1").acceptedOrders).toEqual([]);
    expect(state.requireAccount("account-2").positions).toEqual([openPosition]);
  });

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

    state.addPosition({ ...first.positions[0]! });
    state.addAcceptedOrder({ ...accepted });
    expect(state.positionCount).toBe(2);
    expect(state.acceptedOrderCount).toBe(1);
    expect(state.requireAccount("account-1").positions).toEqual(first.positions);
    expect(state.acceptedOrdersForAccount("account-1")).toEqual([accepted]);
  });

  it("keeps a symbol required while any pending, accepted or position reference remains", () => {
    const hydrated = {
      ...account("account-1"),
      positions: [],
      pendingOrders: [],
      acceptedOrders: [],
    };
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

    state.removeAcceptedOrder(accepted.id, "account-1");
    expect(state.acceptedOrderCount).toBe(0);
    expect(state.pendingOrdersForSymbol("EURUSD")).toEqual([pending]);
    expect(state.symbols).toEqual(["EURUSD"]);

    state.removePendingOrder(pending.id, "account-1");
    expect(state.pendingOrderCount).toBe(0);
    expect(state.symbols).toEqual([]);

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
    positionAndAccepted.removeAcceptedOrder(accepted.id, "account-1");
    expect(positionAndAccepted.acceptedOrderCount).toBe(0);
    expect(positionAndAccepted.positionCount).toBe(1);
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
