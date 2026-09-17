import { describe, expect, it } from "vitest";
import {
  initialOrderStatus,
  isDay31OrderTransitionAllowed,
  validatePlaceOrderCommand,
  type PlaceOrderCommand,
} from "./order.js";

const validMarketOrder: PlaceOrderCommand = {
  accountId: "account-1",
  clientCommandId: "command-1",
  orderType: "MARKET",
  side: "BUY",
  symbol: "NAS100",
  requestedVolume: "1.2500",
};

describe("Day 31 order domain", () => {
  it("normalizes authoritative decimal strings and assigns bounded initial states", () => {
    expect(validatePlaceOrderCommand(validMarketOrder)).toMatchObject({
      requestedVolume: "1.25",
      requestedPrice: null,
      stopLoss: null,
      takeProfit: null,
    });
    expect(initialOrderStatus("MARKET")).toBe("ACCEPTED");
    expect(initialOrderStatus("LIMIT")).toBe("PENDING");
    expect(initialOrderStatus("STOP")).toBe("PENDING");
  });

  it.each([
    ["MARKET with price", { ...validMarketOrder, requestedPrice: "100" }],
    ["LIMIT without price", { ...validMarketOrder, orderType: "LIMIT" as const }],
    ["STOP without price", { ...validMarketOrder, orderType: "STOP" as const }],
    ["zero volume", { ...validMarketOrder, requestedVolume: "0" }],
    ["negative volume", { ...validMarketOrder, requestedVolume: "-1" }],
    ["malformed volume", { ...validMarketOrder, requestedVolume: "NaN" }],
    ["infinite volume", { ...validMarketOrder, requestedVolume: "Infinity" }],
    ["scientific volume", { ...validMarketOrder, requestedVolume: "1e2" }],
    ["zero stop loss", { ...validMarketOrder, stopLoss: "0" }],
    ["negative take profit", { ...validMarketOrder, takeProfit: "-1" }],
    ["excess scale", { ...validMarketOrder, requestedVolume: "0.000000001" }],
    ["excess integer digits", { ...validMarketOrder, requestedVolume: "10000000000000000" }],
    ["empty command ID", { ...validMarketOrder, clientCommandId: "  " }],
  ])("rejects %s", (_label, command) => {
    expect(() => validatePlaceOrderCommand(command)).toThrow();
  });

  it("permits only the Day 31-owned pending cancellation transition", () => {
    expect(isDay31OrderTransitionAllowed("PENDING", "CANCELLED")).toBe(true);
    expect(isDay31OrderTransitionAllowed("PENDING", "TRIGGERED")).toBe(false);
    expect(isDay31OrderTransitionAllowed("ACCEPTED", "FILLED")).toBe(false);
    expect(isDay31OrderTransitionAllowed("FILLED", "CANCELLED")).toBe(false);
  });
});
