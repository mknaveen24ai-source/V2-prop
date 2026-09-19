import { describe, expect, it } from "vitest";
import { toChartCandle, toChartCandles } from "../lib/chart-adapter";

const bar = Object.freeze({
  openTime: "2026-09-18T07:00:00.000Z",
  open: "1.12340000",
  high: "1.12450000",
  low: "1.12300000",
  close: "1.12410000",
  isOpen: false,
});

describe("chart visualization adapter", () => {
  it("converts only plotting values and leaves source strings intact", () => {
    expect(toChartCandle(bar)).toEqual({
      time: Date.parse(bar.openTime) / 1000,
      open: 1.1234,
      high: 1.1245,
      low: 1.123,
      close: 1.1241,
    });
    expect(bar.open).toBe("1.12340000");
  });

  it("rejects malformed time, noncanonical price, and unordered candles", () => {
    expect(() => toChartCandle({ ...bar, openTime: "bad" })).toThrow();
    expect(() => toChartCandle({ ...bar, open: "Infinity" })).toThrow();
    expect(() => toChartCandle({ ...bar, open: "0" })).toThrow();
    expect(() => toChartCandles([bar, bar])).toThrow();
  });
});
