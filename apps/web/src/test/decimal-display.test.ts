import { describe, expect, it } from "vitest";
import { formatCurrencyDecimal, groupDecimalString } from "../lib/decimal-display";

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
});
