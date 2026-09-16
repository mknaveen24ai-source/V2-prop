import { describe, expect, it } from "vitest";
import {
  formatCurrencyDecimal,
  formatCurrencyForDisplay,
  formatDecimalForDisplay,
  formatPercentDecimal,
  groupDecimalString,
} from "../lib/decimal-display";

describe("string-only decimal display", () => {
  it.each([
    ["100000", "100,000"],
    ["100000.00", "100,000.00"],
    ["49.95", "49.95"],
    ["0.10", "0.10"],
    ["-1000.50", "-1,000.50"],
  ])("groups %s without changing its decimal content", (input, expected) => {
    expect(groupDecimalString(input)).toBe(expected);
  });

  it("keeps currency explicit without numeric coercion or rounding", () => {
    expect(formatCurrencyDecimal("9007199254740993.10", "USD")).toBe(
      "USD 9,007,199,254,740,993.10",
    );
  });

  it("trims display-only trailing zeroes without crossing the safe-integer boundary", () => {
    expect(formatDecimalForDisplay("900719925474099312345.12000000")).toBe(
      "900,719,925,474,099,312,345.12",
    );
    expect(formatDecimalForDisplay("-0.00000001")).toBe("-0.00000001");
  });

  it("formats backend percentage strings without numeric conversion", () => {
    expect(formatPercentDecimal("20.00000000")).toBe("20%");
    expect(formatPercentDecimal("12.50000000")).toBe("12.5%");
  });

  it("formats checkout currency strings without floating-point conversion", () => {
    expect(formatCurrencyForDisplay("900719925474099312345.12000000", "USD")).toBe(
      "USD 900,719,925,474,099,312,345.12",
    );
  });
});
