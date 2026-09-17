import { describe, expect, it } from "vitest";
import { orderListQuerySchema, placeOrderSchema } from "./trading.schemas.js";

describe("trader order HTTP schemas", () => {
  it.each([
    { orderType: "MARKET", requestedPrice: undefined },
    { orderType: "LIMIT", requestedPrice: "1.12345678" },
    { orderType: "STOP", requestedPrice: "1.12345678" },
  ] as const)("accepts canonical $orderType string-decimal commands", (variant) => {
    expect(
      placeOrderSchema.safeParse({
        orderType: variant.orderType,
        side: "BUY",
        symbol: "EURUSD",
        requestedVolume: "1.00000000",
        ...(variant.requestedPrice === undefined ? {} : { requestedPrice: variant.requestedPrice }),
      }).success,
    ).toBe(true);
  });

  it("rejects noncanonical symbols, numeric financial values, invalid precision, and zero quantity", () => {
    const base = {
      orderType: "LIMIT",
      side: "BUY",
      symbol: "EURUSD",
      requestedVolume: "1",
      requestedPrice: "1.1",
    } as const;
    for (const input of [
      { ...base, symbol: "USTEC" },
      { ...base, requestedVolume: 1 },
      { ...base, requestedVolume: "0.00000000" },
      { ...base, requestedVolume: "1.000000001" },
      { ...base, requestedVolume: "10000000000000000" },
      { ...base, requestedPrice: "1e3" },
      { ...base, requestedPrice: "Infinity" },
      { ...base, extra: true },
    ]) {
      expect(placeOrderSchema.safeParse(input).success).toBe(false);
    }
  });

  it("enforces MARKET versus pending requested-price semantics", () => {
    expect(
      placeOrderSchema.safeParse({
        orderType: "MARKET",
        side: "BUY",
        symbol: "EURUSD",
        requestedVolume: "1",
        requestedPrice: "1.1",
      }).success,
    ).toBe(false);
    expect(
      placeOrderSchema.safeParse({
        orderType: "STOP",
        side: "SELL",
        symbol: "EURUSD",
        requestedVolume: "1",
      }).success,
    ).toBe(false);
  });

  it("bounds order-list pagination independently of financial values", () => {
    expect(orderListQuerySchema.parse({})).toEqual({ limit: 100 });
    expect(orderListQuerySchema.safeParse({ limit: "200" }).success).toBe(true);
    expect(orderListQuerySchema.safeParse({ limit: "201" }).success).toBe(false);
  });
});
