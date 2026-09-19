import { afterEach, describe, expect, it, vi } from "vitest";
import { BiQuoteHistoricalMarketDataProvider } from "./biquote-historical-market-data-provider.js";
import { HISTORICAL_BAR_INTERVALS } from "../historical-market-data-provider.js";

const first = Object.freeze({
  openTime: "2026-09-18T07:00:00.000Z",
  open: 1.1234,
  high: 1.1245,
  low: 1.123,
  close: 1.1241,
  isOpen: false,
  volume: 17,
  tickVolume: 9,
});
const second = Object.freeze({
  openTime: "2026-09-18T08:00:00.000Z",
  open: 1.1241,
  high: 1.125,
  low: 1.1239,
  close: 1.1248,
  isOpen: true,
});

function harness(payload: unknown, status = 200) {
  const fetchImplementation = vi
    .fn<typeof fetch>()
    .mockResolvedValue(new Response(JSON.stringify(payload), { status }));
  const provider = new BiQuoteHistoricalMarketDataProvider({
    baseUrl: "https://history.example.test/",
    requestTimeoutMilliseconds: 5000,
    fetchImplementation,
  });
  return { provider, fetchImplementation };
}

afterEach(() => vi.useRealTimers());

describe("BiQuote historical candles", () => {
  it.each(HISTORICAL_BAR_INTERVALS)("normalizes %s and forwards limit", async (interval) => {
    const test = harness({ symbol: "EURUSD", interval, bars: [second, first] });
    const result = await test.provider.getBars({ symbol: "EURUSD", interval, limit: 300 });
    expect(result).toEqual({
      symbol: "EURUSD",
      interval,
      bars: [
        {
          openTime: first.openTime,
          open: "1.1234",
          high: "1.1245",
          low: "1.123",
          close: "1.1241",
          isOpen: false,
        },
        {
          openTime: second.openTime,
          open: "1.1241",
          high: "1.125",
          low: "1.1239",
          close: "1.1248",
          isOpen: true,
        },
      ],
    });
    const url = test.fetchImplementation.mock.calls[0]?.[0] as URL;
    expect(url.pathname).toBe("/api/EURUSD/ohlc");
    expect(url.searchParams.get("interval")).toBe(interval);
    expect(url.searchParams.get("limit")).toBe("300");
    expect(url.searchParams.has("from")).toBe(false);
  });

  it.each([
    ["NAS100", "USTEC"],
    ["GER40", "DE30"],
    ["FRA40", "FR40"],
  ] as const)("maps %s to %s without leaking the alias", async (symbol, alias) => {
    const test = harness({ symbol: alias, interval: "1h", bars: [] });
    expect(await test.provider.getBars({ symbol, interval: "1h", limit: 2 })).toEqual({
      symbol,
      interval: "1h",
      bars: [],
    });
    expect((test.fetchImplementation.mock.calls[0]?.[0] as URL).pathname).toBe(
      `/api/${alias}/ohlc`,
    );
  });

  it.each([
    ["malformed root", []],
    ["wrong symbol", { symbol: "GBPUSD", interval: "1h", bars: [first] }],
    ["wrong interval", { symbol: "EURUSD", interval: "5m", bars: [first] }],
    ["malformed bar", { symbol: "EURUSD", interval: "1h", bars: [{ ...first, isOpen: "yes" }] }],
    [
      "invalid date",
      { symbol: "EURUSD", interval: "1h", bars: [{ ...first, openTime: "yesterday" }] },
    ],
    ["zero price", { symbol: "EURUSD", interval: "1h", bars: [{ ...first, open: 0 }] }],
    ["negative price", { symbol: "EURUSD", interval: "1h", bars: [{ ...first, low: -1 }] }],
    [
      "invalid relationship",
      { symbol: "EURUSD", interval: "1h", bars: [{ ...first, high: 1.12 }] },
    ],
    ["duplicate time", { symbol: "EURUSD", interval: "1h", bars: [first, first] }],
    [
      "multiple open",
      { symbol: "EURUSD", interval: "1h", bars: [{ ...first, isOpen: true }, second] },
    ],
    [
      "old open",
      {
        symbol: "EURUSD",
        interval: "1h",
        bars: [
          { ...first, isOpen: true },
          { ...second, isOpen: false },
        ],
      },
    ],
    ["unexpected field", { symbol: "EURUSD", interval: "1h", bars: [{ ...first, price: 4 }] }],
  ])("rejects %s", async (_name, payload) => {
    const test = harness(payload);
    await expect(
      test.provider.getBars({ symbol: "EURUSD", interval: "1h", limit: 2 }),
    ).rejects.toMatchObject({ code: "INVALID_PAYLOAD" });
  });

  it("maps HTTP and network failure without exposing internals", async () => {
    const http = harness("upstream failure", 503);
    await expect(
      http.provider.getBars({ symbol: "EURUSD", interval: "1h", limit: 2 }),
    ).rejects.toMatchObject({ code: "UNAVAILABLE" });
    const network = harness({});
    network.fetchImplementation.mockRejectedValueOnce(new Error("secret upstream address"));
    await expect(
      network.provider.getBars({ symbol: "EURUSD", interval: "1h", limit: 2 }),
    ).rejects.toMatchObject({ code: "UNAVAILABLE" });
  });

  it("aborts on timeout", async () => {
    vi.useFakeTimers();
    const fetchImplementation = vi.fn<typeof fetch>().mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        }),
    );
    const provider = new BiQuoteHistoricalMarketDataProvider({
      baseUrl: "https://history.example.test",
      requestTimeoutMilliseconds: 50,
      fetchImplementation,
    });
    const pending = provider.getBars({ symbol: "EURUSD", interval: "1h", limit: 2 });
    const assertion = expect(pending).rejects.toMatchObject({ code: "TIMEOUT" });
    await vi.advanceTimersByTimeAsync(50);
    await assertion;
    expect(fetchImplementation.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  });
});
