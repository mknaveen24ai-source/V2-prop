import { describe, expect, it } from "vitest";
import { protectiveExitReason } from "./position-protection.js";

describe("protectiveExitReason", () => {
  it.each([
    ["BUY", "99", "110", { bid: "99", ask: "99.2" }, "STOP_LOSS"],
    ["BUY", "99", "110", { bid: "110", ask: "110.2" }, "TAKE_PROFIT"],
    ["SELL", "110", "99", { bid: "109.8", ask: "110" }, "STOP_LOSS"],
    ["SELL", "110", "99", { bid: "98.8", ask: "99" }, "TAKE_PROFIT"],
  ] as const)(
    "detects %s protection at the inclusive executable price",
    (side, stopLoss, takeProfit, quote, expected) => {
      expect(protectiveExitReason({ side, stopLoss, takeProfit }, quote)).toBe(expected);
    },
  );

  it("does not use ask to trigger a BUY stop", () => {
    expect(
      protectiveExitReason(
        { side: "BUY", stopLoss: "99", takeProfit: "110" },
        { bid: "99.1", ask: "98.9" },
      ),
    ).toBeNull();
  });

  it("gives stop loss deterministic priority when invalid legacy levels both touch", () => {
    expect(
      protectiveExitReason(
        { side: "BUY", stopLoss: "110", takeProfit: "90" },
        { bid: "100", ask: "100.2" },
      ),
    ).toBe("STOP_LOSS");
  });
});
