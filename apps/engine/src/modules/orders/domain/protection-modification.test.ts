import { describe, expect, it } from "vitest";
import { validateProtectionLevels } from "./protection-modification.js";
describe("exact protection validation", () => {
  it.each([
    ["BUY", "stopLoss", "1.09", true],
    ["BUY", "stopLoss", "1.1", false],
    ["BUY", "stopLoss", "1.11", false],
    ["BUY", "takeProfit", "1.11", true],
    ["BUY", "takeProfit", "1.1", false],
    ["BUY", "takeProfit", "1.09", false],
    ["SELL", "stopLoss", "1.11", true],
    ["SELL", "stopLoss", "1.1", false],
    ["SELL", "stopLoss", "1.09", false],
    ["SELL", "takeProfit", "1.09", true],
    ["SELL", "takeProfit", "1.1", false],
    ["SELL", "takeProfit", "1.11", false],
  ] as const)("%s %s=%s valid=%s", (side, field, value, valid) => {
    const validate = () => validateProtectionLevels("EURUSD", side, "1.1", { [field]: value });
    if (valid) expect(validate).not.toThrow();
    else expect(validate).toThrow("wrong side");
  });
  it.each(["0", "-1", "1e0", "1.099999", "10000000000000000", "0.000000001"])(
    "rejects invalid precision or decimal %s",
    (value) =>
      expect(() => validateProtectionLevels("EURUSD", "BUY", "1.1", { stopLoss: value })).toThrow(),
  );
  it("allows removal and checks symbol tick sizes exactly", () => {
    expect(() =>
      validateProtectionLevels("EURUSD", "BUY", "1.1", { stopLoss: null, takeProfit: null }),
    ).not.toThrow();
    expect(() =>
      validateProtectionLevels("XAUUSD", "BUY", "2500.01", { stopLoss: "2500.001" }),
    ).toThrow("tick size");
    expect(() =>
      validateProtectionLevels("XAUUSD", "BUY", "2500.01", { stopLoss: "2500.00" }),
    ).not.toThrow();
  });
});
