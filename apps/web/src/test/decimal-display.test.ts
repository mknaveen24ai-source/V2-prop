import { describe, expect, it } from "vitest";
import {
  formatCurrencyDecimal,
  formatCurrencyForDisplay,
  formatDecimalForDisplay,
  formatPercentDecimal,
  formatPriceForDisplay,
  formatVolumeForDisplay,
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

describe("instrument price and independent volume display", () => {
  it.each([
    ["2650.40", 2, "2,650.40"],
    ["2650.4", 2, "2,650.40"],
    ["2650.00000000", 2, "2,650.00"],
    ["1.08500", 5, "1.08500"],
    ["1.085", 5, "1.08500"],
    ["1.08510", 5, "1.08510"],
    ["1.29415", 5, "1.29415"],
    ["149.300", 3, "149.300"],
    ["149.3", 3, "149.300"],
    ["42000.00000000", 1, "42,000.0"],
    ["5700.5", 2, "5,700.50"],
    ["38500.00000000", 0, "38,500"],
    ["9007199254740993.12500000", 2, "9,007,199,254,740,993.13"],
    ["999.999", 2, "1,000.00"],
    ["-1.235", 2, "-1.24"],
    ["1.2349", 2, "1.23"],
  ])("formats %s to %i digits exactly", (value, digits, expected) => {
    expect(formatPriceForDisplay(value, digits)).toBe(expected);
  });

  it.each(["NaN", "1e-5", "", "1,000.00", "1.2.3"])(
    "preserves malformed value %s safely",
    (value) => {
      expect(formatPriceForDisplay(value, 2)).toBe(value);
    },
  );
  it.each([-1, 1.5, 9, NaN, Infinity])("preserves values when digits %s are invalid", (digits) => {
    expect(formatPriceForDisplay("1.234", digits)).toBe("1.234");
  });
  it.each([
    ["1.00000000", "1.00"],
    ["0.50000000", "0.50"],
    ["0.00100000", "0.001"],
    ["1.12345678", "1.12345678"],
  ])("formats volume %s independently", (value, expected) => {
    expect(formatVolumeForDisplay(value)).toBe(expected);
  });
});
