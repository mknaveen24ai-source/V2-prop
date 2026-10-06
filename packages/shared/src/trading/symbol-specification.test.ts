import { describe, expect, it } from "vitest";
import { symbolSpecification } from "./symbol-specification.js";

export const reviewedPrecision = [
  ["EURUSD", 5, "0.00001"],
  ["GBPUSD", 5, "0.00001"],
  ["USDJPY", 3, "0.001"],
  ["USDCHF", 5, "0.00001"],
  ["AUDUSD", 5, "0.00001"],
  ["USDCAD", 5, "0.00001"],
  ["NZDUSD", 5, "0.00001"],
  ["EURGBP", 5, "0.00001"],
  ["EURJPY", 3, "0.001"],
  ["GBPJPY", 3, "0.001"],
  ["EURCHF", 5, "0.00001"],
  ["EURCAD", 5, "0.00001"],
  ["EURAUD", 5, "0.00001"],
  ["GBPAUD", 5, "0.00001"],
  ["GBPCAD", 5, "0.00001"],
  ["GBPCHF", 5, "0.00001"],
  ["AUDJPY", 3, "0.001"],
  ["AUDCAD", 5, "0.00001"],
  ["CADJPY", 3, "0.001"],
  ["CHFJPY", 3, "0.001"],
  ["XAUUSD", 2, "0.01"],
  ["XAGUSD", 3, "0.001"],
  ["US30", 1, "0.1"],
  ["US500", 2, "0.01"],
  ["NAS100", 2, "0.01"],
  ["GER40", 1, "0.1"],
  ["UK100", 1, "0.1"],
  ["JP225", 0, "1"],
  ["FRA40", 1, "0.1"],
  ["AUS200", 1, "0.1"],
] as const;

describe("authoritative symbol presentation precision", () => {
  it.each(reviewedPrecision)("publishes reviewed precision for %s", (symbol, digits, tickSize) => {
    const specification = symbolSpecification(symbol);
    expect(specification).toMatchObject({ digits, tickSize });
    expect(Object.isFrozen(specification)).toBe(true);
  });
  it("preserves financial specification fields", () => {
    expect(symbolSpecification("EURUSD")).toMatchObject({
      assetClass: "FOREX",
      contractSize: "100000",
      notionalCurrency: "EUR",
      profitCurrency: "USD",
      leverage: "30",
    });
    expect(symbolSpecification("XAUUSD")).toMatchObject({
      assetClass: "METAL",
      contractSize: "100",
      notionalCurrency: "USD",
      profitCurrency: "USD",
      leverage: "10",
    });
    expect(symbolSpecification("JP225")).toMatchObject({
      assetClass: "INDEX",
      contractSize: "1",
      notionalCurrency: "JPY",
      profitCurrency: "JPY",
      leverage: "10",
    });
  });
  it.each(["USTEC", "DE30", "FR40", "BTCUSD", "EURUSD.PRO", "toString"])(
    "rejects unsupported %s",
    (symbol) => {
      expect(() => symbolSpecification(symbol)).toThrow("No authoritative specification");
    },
  );
});
