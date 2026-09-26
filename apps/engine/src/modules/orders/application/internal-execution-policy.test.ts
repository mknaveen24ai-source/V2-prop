import { describe, expect, it } from "vitest";
import { decimalFromString } from "@propfirm/shared/decimal";
import { createHydratedAccountFixture } from "../../runtime/domain/engine-hot-state.fixture.js";
import {
  convertToUsd,
  InternalExecutionPolicy,
  quantizeRequiredMargin,
} from "./internal-execution-policy.js";
import type { MarketExecutionQuote } from "./ports.js";

const account = createHydratedAccountFixture("account-1");
const quotes: Readonly<Record<string, readonly [string, string]>> = {
  EURUSD: ["1.2", "1.2001"],
  GBPUSD: ["1.5", "1.5001"],
  USDJPY: ["149", "150"],
  EURGBP: ["0.8", "0.8001"],
  XAUUSD: ["2999", "3000"],
  XAGUSD: ["29", "30"],
  US30: ["41999", "42000"],
  GER40: ["19999", "20000"],
  JP225: ["44999", "45000"],
};
function quote(symbol: string): MarketExecutionQuote {
  const prices = quotes[symbol];
  if (prices === undefined) throw new Error("Quote missing");
  return {
    symbol,
    bid: prices[0],
    ask: prices[1],
    providerId: "canonical",
    providerTimestamp: "2026-09-10T12:00:00Z",
  };
}
function order(symbol: string) {
  return {
    id: "order-1",
    tradingAccountId: account.id,
    orderType: "MARKET" as const,
    side: "BUY" as const,
    symbol,
    requestedVolume: "1",
    requestedPrice: null,
    stopLoss: null,
    takeProfit: null,
    version: 0n,
  };
}
const configuration = {
  spreadMarkupPoints: "0",
  adverseSlippagePoints: "0",
  commission: "0",
};

describe("internal V2 execution margin policy", () => {
  it.each([
    ["3333.333333333333333333333333", "3333.33333334", "repeating positive value"],
    ["42.12345678", "42.12345678", "already-exact 8-decimal value"],
    ["42.125", "42.12500000", "value with fewer than 8 decimals"],
    ["42.123456780", "42.12345678", "value whose 9th decimal is zero"],
    ["42.123456781", "42.12345679", "value whose 9th decimal is positive"],
  ])("rounds %s to %s at the persistence boundary (%s)", (value, expected) => {
    expect(quantizeRequiredMargin(decimalFromString(value))).toBe(expected);
  });

  it("persists the exact 100000 / 30 policy example with upward rounding", () => {
    const policy = new InternalExecutionPolicy({ requireTradableQuote: quote }, configuration);
    expect(
      policy.resolveMarketExecutionPolicy(account, order("USDJPY"), quote("USDJPY")),
    ).toMatchObject({ available: true, policy: { requiredMargin: "3333.33333334" } });
  });

  it("leaves challenge position count and same-account hedging unrestricted", () => {
    const policy = new InternalExecutionPolicy({ requireTradableQuote: quote }, configuration);
    expect(
      policy.resolveMarketExecutionPolicy(account, order("EURUSD"), quote("EURUSD")),
    ).toMatchObject({
      available: true,
      policy: { maxOpenPositions: null, hedgingRestricted: false },
    });
  });

  it.each([
    ["EURUSD", "4000.00000000"],
    ["USDJPY", "3333.33333334"],
    ["EURGBP", "4000.00000000"],
    ["XAUUSD", "30000.00000000"],
    ["XAGUSD", "15000.00000000"],
    ["US30", "4200.00000000"],
    ["GER40", "2400.00000000"],
    ["JP225", "30.00000000"],
  ])("calculates %s margin from lot contracts and current canonical quotes", (symbol, expected) => {
    const reads: string[] = [];
    const policy = new InternalExecutionPolicy(
      {
        requireTradableQuote: (requested) => {
          reads.push(requested);
          return quote(requested);
        },
      },
      configuration,
    );
    expect(
      policy.resolveMarketExecutionPolicy(account, order(symbol), quote(symbol)),
    ).toMatchObject({ available: true, policy: { requiredMargin: expected } });
    if (symbol === "EURGBP") expect(reads).toEqual(["EURUSD"]);
  });

  it.each(["EURGBP", "GER40", "JP225"])(
    "fails closed when %s conversion is unavailable or wrong-symbol",
    (symbol) => {
      for (const requireTradableQuote of [
        () => {
          throw new Error("Missing/stale quote");
        },
        () => quote("GBPUSD"),
      ]) {
        const policy = new InternalExecutionPolicy({ requireTradableQuote }, configuration);
        expect(
          policy.resolveMarketExecutionPolicy(account, order(symbol), quote(symbol)).available,
        ).toBe(false);
      }
    },
  );

  it.each([
    ["EUR", "10", "12"],
    ["EUR", "-10", "-12.001"],
    ["JPY", "150", "1"],
    ["JPY", "-149", "-1"],
    ["USD", "10", "10"],
  ])("converts signed %s amount %s with the required bid/ask side", (currency, value, expected) => {
    expect(convertToUsd(decimalFromString(value), currency, quote).toFixed()).toBe(expected);
  });

  it("does not use the execution price or quote currency to value FX base notional", () => {
    const policy = new InternalExecutionPolicy({ requireTradableQuote: quote }, configuration);
    expect(
      policy.resolveMarketExecutionPolicy(account, order("EURGBP"), {
        ...quote("EURGBP"),
        bid: "0.9",
        ask: "0.91",
      }),
    ).toMatchObject({ available: true, policy: { requiredMargin: "4000.00000000" } });
  });
});
