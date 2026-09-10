import { describe, expect, it } from "vitest";
import { calculateExecutionPricing, LimitOrderUnmarketableError } from "./execution-pricing.js";

describe("LIMIT and STOP execution prices", () => {
  it.each([
    ["BUY", "98", "99", "100", "99", "99.25"],
    ["BUY", "99", "100", "100", "100", "100"],
    ["SELL", "101", "102", "100", "101", "100.75"],
    ["SELL", "100", "101", "100", "100", "100"],
  ] as const)(
    "executes marketable %s LIMIT with bid %s ask %s at %s",
    (side, providerBid, providerAsk, limitPrice, expectedBase, expectedExecution) => {
      expect(
        calculateExecutionPricing({
          providerBid,
          providerAsk,
          side,
          limitPrice,
          spreadMarkupPoints: "0",
          adverseSlippagePoints: "0.25",
        }),
      ).toMatchObject({
        baseExecutionPrice: expectedBase,
        executionPrice: expectedExecution,
      });
    },
  );

  it.each([
    ["BUY", "100", "101"],
    ["SELL", "99", "100"],
  ] as const)("keeps an unmarketable %s LIMIT retryable", (side, providerBid, providerAsk) => {
    expect(() =>
      calculateExecutionPricing({
        providerBid,
        providerAsk,
        side,
        limitPrice: "100",
        spreadMarkupPoints: "0",
        adverseSlippagePoints: "0.25",
      }),
    ).toThrow(LimitOrderUnmarketableError);
  });

  it.each([
    ["BUY", "105", "106", "106.25"],
    ["SELL", "94", "95", "93.75"],
  ] as const)(
    "executes %s STOP gaps at the current slipped market price",
    (side, providerBid, providerAsk, expected) => {
      expect(
        calculateExecutionPricing({
          providerBid,
          providerAsk,
          side,
          spreadMarkupPoints: "0",
          adverseSlippagePoints: "0.25",
        }).executionPrice,
      ).toBe(expected);
    },
  );
});
