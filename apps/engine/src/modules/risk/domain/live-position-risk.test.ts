import { describe, expect, it } from "vitest";
import { createHydratedAccountFixture } from "../../runtime/domain/engine-hot-state.fixture.js";
import type { HydratedPosition } from "../../runtime/domain/index.js";
import {
  calculateLiveAccountRisk,
  calculatePositionFloatingPnl,
  LiveRiskCalculationError,
  type AuthoritativeRiskQuote,
} from "./live-position-risk.js";

function position(
  symbol: string,
  side: "BUY" | "SELL",
  entryPrice: string,
  openVolume = "1",
): HydratedPosition {
  return {
    id: `position-${symbol}-${side}`,
    tradingAccountId: "account-1",
    symbol,
    side,
    openVolume,
    entryPrice,
    requiredMargin: "1000",
    stopLoss: null,
    takeProfit: null,
    status: "OPEN",
    version: 0n,
  };
}

function quotes(values: Readonly<Record<string, readonly [string, string]>>) {
  return (symbol: string): AuthoritativeRiskQuote => {
    const value = values[symbol];
    if (value === undefined) throw new Error(`missing ${symbol}`);
    return { symbol, bid: value[0], ask: value[1] };
  };
}

describe("authoritative live position P&L", () => {
  it("marks LONG at Bid and SHORT at Ask, never midpoint", () => {
    const resolve = quotes({ EURUSD: ["1.2", "1.4"] });
    expect(calculatePositionFloatingPnl(position("EURUSD", "BUY", "1.1"), resolve)).toBe("10000");
    expect(calculatePositionFloatingPnl(position("EURUSD", "SELL", "1.5"), resolve)).toBe("10000");
  });

  it("uses sign-aware direct USD conversion", () => {
    const resolve = quotes({ EURGBP: ["0.9", "0.91"], GBPUSD: ["1.25", "1.26"] });
    expect(calculatePositionFloatingPnl(position("EURGBP", "BUY", "0.8"), resolve)).toBe("12500");
    expect(calculatePositionFloatingPnl(position("EURGBP", "BUY", "1"), resolve)).toBe("-12600");
  });

  it("uses sign-aware inverse USD conversion for JPY", () => {
    const resolve = quotes({ EURJPY: ["150.15", "150.16"], USDJPY: ["149", "150"] });
    expect(calculatePositionFloatingPnl(position("EURJPY", "BUY", "150"), resolve)).toBe("100");
    expect(calculatePositionFloatingPnl(position("EURJPY", "BUY", "150.299"), resolve)).toBe(
      "-100",
    );
  });

  it.each([
    ["GER40", "EURUSD", "1.1", "110"],
    ["UK100", "GBPUSD", "1.25", "125"],
    ["JP225", "USDJPY", "100", "1"],
    ["AUS200", "AUDUSD", "0.65", "65"],
  ] as const)("converts %s through %s", (symbol, conversionSymbol, conversionBid, expected) => {
    const resolve = quotes({
      [symbol]: ["101", "102"],
      [conversionSymbol]: [conversionBid, conversionBid],
    });
    expect(calculatePositionFloatingPnl(position(symbol, "BUY", "1"), resolve)).toBe(expected);
  });

  it.each([
    ["XAUUSD", "2000", "2001", "0.5", "50"],
    ["XAGUSD", "25", "25.5", "0.2", "500"],
  ] as const)(
    "uses the authoritative %s contract size",
    (symbol, entryPrice, bid, volume, expected) => {
      expect(
        calculatePositionFloatingPnl(
          position(symbol, "BUY", entryPrice, volume),
          quotes({ [symbol]: [bid, bid] }),
        ),
      ).toBe(expected);
    },
  );

  it("does not request conversion for USD profit and preserves decimal precision", () => {
    let calls = 0;
    const result = calculatePositionFloatingPnl(
      position("EURUSD", "BUY", "1.00000001", "0.01"),
      (symbol) => {
        calls += 1;
        return { symbol, bid: "1.00000002", ask: "1.00000003" };
      },
    );
    expect(result).toBe("0.00001");
    expect(calls).toBe(1);
  });

  it("fails closed for missing, stale, wrong-feed, or invalid conversion quotes", () => {
    const open = position("EURGBP", "BUY", "0.8");
    const failures = [
      () => calculatePositionFloatingPnl(open, quotes({ EURGBP: ["0.9", "0.91"] })),
      () =>
        calculatePositionFloatingPnl(open, (symbol) => {
          if (symbol === "EURGBP") return { symbol, bid: "0.9", ask: "0.91" };
          throw new Error("stale");
        }),
      () =>
        calculatePositionFloatingPnl(open, (symbol) =>
          symbol === "EURGBP"
            ? { symbol, bid: "0.9", ask: "0.91" }
            : { symbol: "EURUSD", bid: "1.25", ask: "1.26" },
        ),
      () =>
        calculatePositionFloatingPnl(
          open,
          quotes({ EURGBP: ["0.9", "0.91"], GBPUSD: ["1.3", "1.2"] }),
        ),
    ];
    for (const failure of failures) {
      expect(failure).toThrow(LiveRiskCalculationError);
    }
  });
});

describe("authoritative live account risk", () => {
  it("aggregates opening required margin without recomputation and permits negative free margin", () => {
    const base = createHydratedAccountFixture("account-1");
    const positions = [
      { ...position("EURUSD", "BUY", "1"), requiredMargin: "3333.33333334" },
      {
        ...position("XAUUSD", "SELL", "2000"),
        id: "position-xau",
        requiredMargin: "987.65432109",
      },
    ];
    const snapshot = calculateLiveAccountRisk(
      { ...base, balance: "100", positions },
      quotes({ EURUSD: ["1", "1"], XAUUSD: ["2000", "2000"] }),
    );
    expect(snapshot).toEqual({
      floatingPnl: "0",
      equity: "100",
      usedMargin: "4320.98765443",
      freeMargin: "-4220.98765443",
    });
  });

  it("never treats missing opening required margin as zero", () => {
    const base = createHydratedAccountFixture("account-1");
    try {
      calculateLiveAccountRisk(
        { ...base, positions: [{ ...position("EURUSD", "BUY", "1"), requiredMargin: null }] },
        quotes({ EURUSD: ["1", "1"] }),
      );
      expect.fail("Missing opening required margin must fail closed");
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(LiveRiskCalculationError);
      if (error instanceof LiveRiskCalculationError) {
        expect(error.code).toBe("REQUIRED_MARGIN_UNAVAILABLE");
      }
    }
  });
});
