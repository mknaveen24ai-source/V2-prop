import { describe, expect, it } from "vitest";
import { calculateExecutionPricing, ExecutionPricingValidationError } from "./execution-pricing.js";

describe("execution pricing", () => {
  it("selects the effective ask for a market buy and applies adverse slippage upward", () => {
    expect(
      calculateExecutionPricing({
        providerBid: "100",
        providerAsk: "101",
        spreadMarkupPoints: "2",
        side: "BUY",
        adverseSlippagePoints: "0.25",
      }),
    ).toEqual({
      effectiveBid: "99",
      effectiveAsk: "102",
      baseExecutionPrice: "102",
      executionPrice: "102.25",
    });
  });

  it("selects the effective bid for a market sell and applies adverse slippage downward", () => {
    expect(
      calculateExecutionPricing({
        providerBid: "100",
        providerAsk: "101",
        spreadMarkupPoints: "2",
        side: "SELL",
        adverseSlippagePoints: "0.25",
      }),
    ).toMatchObject({ baseExecutionPrice: "99", executionPrice: "98.75" });
  });

  it("permits zero markup and zero slippage", () => {
    expect(
      calculateExecutionPricing({
        providerBid: "1.2",
        providerAsk: "1.3",
        spreadMarkupPoints: "0",
        side: "BUY",
        adverseSlippagePoints: "0",
      }),
    ).toEqual({
      effectiveBid: "1.2",
      effectiveAsk: "1.3",
      baseExecutionPrice: "1.3",
      executionPrice: "1.3",
    });
  });

  it("preserves deterministic decimal precision without Number arithmetic", () => {
    expect(
      calculateExecutionPricing({
        providerBid: "1.000000000000000001",
        providerAsk: "1.000000000000000003",
        spreadMarkupPoints: "0.000000000000000004",
        side: "SELL",
        adverseSlippagePoints: "0.000000000000000002",
      }),
    ).toEqual({
      effectiveBid: "0.999999999999999999",
      effectiveAsk: "1.000000000000000005",
      baseExecutionPrice: "0.999999999999999999",
      executionPrice: "0.999999999999999997",
    });
  });

  it("preserves exact numeric(24,8)-scale arithmetic through precise half-markup", () => {
    expect(
      calculateExecutionPricing({
        providerBid: "1234567890123456.12345678",
        providerAsk: "1234567890123456.12345679",
        spreadMarkupPoints: "0.00000001",
        side: "BUY",
        adverseSlippagePoints: "0.00000001",
      }),
    ).toEqual({
      effectiveBid: "1234567890123456.123456775",
      effectiveAsk: "1234567890123456.123456795",
      baseExecutionPrice: "1234567890123456.123456795",
      executionPrice: "1234567890123456.123456805",
    });
  });

  it.each([
    ["malformed provider bid", { providerBid: "NaN" }],
    ["malformed provider ask", { providerAsk: "NaN" }],
    ["zero provider bid", { providerBid: "0" }],
    ["negative provider bid", { providerBid: "-1" }],
    ["zero provider ask", { providerAsk: "0" }],
    ["negative provider ask", { providerAsk: "-1" }],
    ["ask below bid", { providerBid: "101", providerAsk: "100" }],
    ["malformed markup", { spreadMarkupPoints: "1e-2" }],
    ["negative markup", { spreadMarkupPoints: "-0.1" }],
    ["negative slippage", { adverseSlippagePoints: "-0.1" }],
    ["malformed slippage", { adverseSlippagePoints: "1e-2" }],
    ["markup producing a non-positive bid", { providerBid: "1", spreadMarkupPoints: "2" }],
    [
      "slippage producing a non-positive sell execution",
      { side: "SELL" as const, adverseSlippagePoints: "101" },
    ],
  ])("rejects %s", (_label, overrides) => {
    expect(() =>
      calculateExecutionPricing({
        providerBid: "100",
        providerAsk: "101",
        spreadMarkupPoints: "0",
        side: "BUY",
        adverseSlippagePoints: "0",
        ...overrides,
      }),
    ).toThrow(ExecutionPricingValidationError);
  });
});
