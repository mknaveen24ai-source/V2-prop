import { describe, expect, it } from "vitest";
import { calculateExecutionPricing } from "./execution-pricing.js";

describe("LIMIT and STOP execution prices", () => {
  it.each([
    ["BUY", "98", "99", "100", "99.25"],
    ["BUY", "100", "101", "100", "100"],
    ["SELL", "101", "102", "100", "100.75"],
    ["SELL", "98", "99", "100", "100"],
  ] as const)(
    "caps %s LIMIT with bid %s ask %s at %s",
    (side, providerBid, providerAsk, limitPrice, expected) => {
      expect(
        calculateExecutionPricing({
          providerBid,
          providerAsk,
          side,
          limitPrice,
          spreadMarkupPoints: "0",
          adverseSlippagePoints: "0.25",
        }).executionPrice,
      ).toBe(expected);
    },
  );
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
