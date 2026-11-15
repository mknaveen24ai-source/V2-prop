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

  // ENG-GATE: EURUSD ticks are 0.00001. Each level is checked one tick before it is reached, at it,
  // and one tick past it, on the executable close side (BUY closes on bid, SELL closes on ask).
  // The non-executable side is placed beyond the level to prove it never triggers.
  it.each([
    // side, stop, target, bid, ask, expected
    ["BUY", "1.09500", "1.12000", "1.09501", "1.09499", null],
    ["BUY", "1.09500", "1.12000", "1.09500", "1.09502", "STOP_LOSS"],
    ["BUY", "1.09500", "1.12000", "1.09499", "1.09501", "STOP_LOSS"],
    ["BUY", "1.09500", "1.12000", "1.11999", "1.12001", null],
    ["BUY", "1.09500", "1.12000", "1.12000", "1.12002", "TAKE_PROFIT"],
    ["BUY", "1.09500", "1.12000", "1.12001", "1.12003", "TAKE_PROFIT"],
    ["SELL", "1.10500", "1.08000", "1.10501", "1.10499", null],
    ["SELL", "1.10500", "1.08000", "1.10498", "1.10500", "STOP_LOSS"],
    ["SELL", "1.10500", "1.08000", "1.10499", "1.10501", "STOP_LOSS"],
    ["SELL", "1.10500", "1.08000", "1.07999", "1.08001", null],
    ["SELL", "1.10500", "1.08000", "1.07998", "1.08000", "TAKE_PROFIT"],
    ["SELL", "1.10500", "1.08000", "1.07997", "1.07999", "TAKE_PROFIT"],
  ] as const)(
    "%s SL %s TP %s at bid %s ask %s -> %s",
    (side, stopLoss, takeProfit, bid, ask, expected) => {
      expect(protectiveExitReason({ side, stopLoss, takeProfit }, { bid, ask })).toBe(expected);
    },
  );

  it.each([
    ["BUY", "1.09500", null, "1.09500", "STOP_LOSS"],
    ["BUY", null, "1.12000", "1.12000", "TAKE_PROFIT"],
    ["SELL", "1.10500", null, "1.10500", "STOP_LOSS"],
    ["SELL", null, "1.08000", "1.08000", "TAKE_PROFIT"],
    ["BUY", null, null, "1.00000", null],
  ] as const)(
    "%s with only SL %s / TP %s set fires at the level %s -> %s",
    (side, stopLoss, takeProfit, mark, expected) => {
      expect(protectiveExitReason({ side, stopLoss, takeProfit }, { bid: mark, ask: mark })).toBe(
        expected,
      );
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
