import { describe, expect, it } from "vitest";
import { formatWeeklyFee, resolveSelection } from "./format.js";

describe("formatWeeklyFee", () => {
  it("formats exact decimal strings without float conversion", () => {
    expect(formatWeeklyFee("14.99000000")).toBe("$14.99");
    expect(formatWeeklyFee("119.99000000")).toBe("$119.99");
    expect(formatWeeklyFee("49")).toBe("$49.00");
    expect(formatWeeklyFee("49.5")).toBe("$49.50");
    expect(formatWeeklyFee("0")).toBe("$0.00");
  });

  it("is exact where IEEE doubles are not", () => {
    // Number("0.1") + Number("0.2") style drift and 17+ significant digits must survive intact.
    expect(formatWeeklyFee("9007199254740993.01")).toBe("$9,007,199,254,740,993.01");
    expect(formatWeeklyFee("0.30000000000000004")).toBe("$0.30000000000000004");
  });

  it("never rounds away value-bearing digits and groups thousands", () => {
    expect(formatWeeklyFee("1234.995")).toBe("$1,234.995");
    expect(formatWeeklyFee("1234567.10")).toBe("$1,234,567.10");
    expect(formatWeeklyFee("007.50")).toBe("$7.50");
  });

  it("rejects non-decimal input loudly", () => {
    for (const bad of ["", "-1.00", "1e3", "NaN", "1.", ".5", "1,000.00", " 1.00", "$1.00"]) {
      expect(() => formatWeeklyFee(bad)).toThrow(RangeError);
    }
  });
});

describe("resolveSelection", () => {
  const tiers = {
    ONE_STEP: [{ accountSize: "10000" }, { accountSize: "25000" }],
    TWO_STEP: [{ accountSize: "25000" }, { accountSize: "50000" }],
    EMPTY: [],
  };

  it("keeps the account size when the new plan offers it", () => {
    expect(resolveSelection(tiers, "TWO_STEP", "25000")).toEqual({
      planId: "TWO_STEP",
      accountSize: "25000",
    });
  });

  it("falls back to the first tier when the size is unavailable or unset", () => {
    expect(resolveSelection(tiers, "TWO_STEP", "10000")).toEqual({
      planId: "TWO_STEP",
      accountSize: "25000",
    });
    expect(resolveSelection(tiers, "ONE_STEP", undefined)).toEqual({
      planId: "ONE_STEP",
      accountSize: "10000",
    });
  });

  it("returns null for plans without tiers", () => {
    expect(resolveSelection(tiers, "EMPTY", "10000")).toBeNull();
    expect(resolveSelection(tiers, "UNKNOWN", "10000")).toBeNull();
  });
});
