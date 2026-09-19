import { describe, expect, it, vi } from "vitest";
import type { ApiClient } from "../lib/api-client";
import { getHistoricalBars, parseHistoricalBars } from "../lib/trading-api";

const first = Object.freeze({
  openTime: "2026-09-18T07:00:00.000Z",
  open: "1.1234",
  high: "1.1245",
  low: "1.123",
  close: "1.1241",
  isOpen: false,
});
const second = Object.freeze({
  openTime: "2026-09-18T08:00:00.000Z",
  open: "1.1241",
  high: "1.125",
  low: "1.1239",
  close: "1.1248",
  isOpen: true,
});

describe("historical trading API", () => {
  it("preserves OHLC strings, exact query, and AbortSignal", async () => {
    const request = vi
      .fn()
      .mockResolvedValue({ data: { symbol: "NAS100", interval: "1h", bars: [first, second] } });
    const client = { request } as ApiClient;
    const controller = new AbortController();
    const result = await getHistoricalBars("NAS100", "1h", 300, controller.signal, client);
    expect(result.bars[0]?.open).toBe("1.1234");
    expect(result.symbol).toBe("NAS100");
    expect(request).toHaveBeenCalledWith(
      "/api/v1/trading/symbols/NAS100/bars?interval=1h&limit=300",
      { signal: controller.signal },
    );
  });

  it("rejects duplicates, descending timestamps, bad values, and aliases", () => {
    const base = { symbol: "EURUSD", interval: "1h" };
    expect(() => parseHistoricalBars({ ...base, bars: [first, first] })).toThrow();
    expect(() => parseHistoricalBars({ ...base, bars: [second, first] })).toThrow();
    expect(() => parseHistoricalBars({ ...base, bars: [{ ...first, open: 1.2 }] })).toThrow();
    expect(() => parseHistoricalBars({ ...base, bars: [{ ...first, open: "-1" }] })).toThrow();
    expect(() => parseHistoricalBars({ ...base, bars: [{ ...first, openTime: "bad" }] })).toThrow();
    expect(() => parseHistoricalBars({ symbol: "USTEC", interval: "1h", bars: [] })).toThrow();
  });
});
