import { describe, expect, it } from "vitest";
import { challengeResetPrice } from "./challenge-reset-pricing.js";

describe("challengeResetPrice", () => {
  it("prices a positive ResetPnl at ten times the base price", () => {
    expect(challengeResetPrice("100.00000000", "1.00000000", 1)).toBe("1000.00000000");
    expect(challengeResetPrice("9.00000000", "0.00000001", 1)).toBe("90.00000000");
    expect(challengeResetPrice("19.5", "250", 1)).toBe("195.00000000");
  });

  it("charges the base price when ResetPnl is zero or negative", () => {
    expect(challengeResetPrice("100.00000000", "0", 1)).toBe("100.00000000");
    expect(challengeResetPrice("100.00000000", "-5.00000000", 1)).toBe("100.00000000");
  });

  it("rejects a non-positive base price", () => {
    expect(() => challengeResetPrice("-1", "1", 1)).toThrow(/base price must be positive/);
  });

  it("fails closed for any phase other than the single One-Step phase", () => {
    for (const phase of [0, 2, 3]) {
      expect(() => challengeResetPrice("100.00000000", "1.00000000", phase)).toThrow(
        /phase .* is invalid/,
      );
    }
  });
});
