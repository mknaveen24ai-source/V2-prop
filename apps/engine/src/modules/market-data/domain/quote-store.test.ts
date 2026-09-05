import type { NormalizedTick } from "@propfirm/providers";
import { describe, expect, it } from "vitest";
import { QuoteStore } from "./quote-store.js";

const NOW = new Date("2026-09-03T12:00:00.000Z");

function store(
  staleAfterMillisecondsBySymbol: Readonly<Record<string, number>> = {
    EURUSD: 30_000,
    XAUUSD: 30_000,
    NAS100: 30_000,
  },
) {
  return new QuoteStore({
    canonicalSymbols: ["EURUSD", "XAUUSD", "NAS100"],
    staleAfterMillisecondsBySymbol,
    futureToleranceMilliseconds: 5_000,
    maximumSpreadBasisPoints: "100",
    maximumJumpBasisPoints: "1000",
  });
}

function tick(change: Partial<NormalizedTick> = {}): NormalizedTick {
  return {
    symbol: "EURUSD",
    bid: "1.10000",
    ask: "1.10010",
    providerTimestamp: "2026-09-03T11:59:59.900Z",
    receivedTimestamp: NOW.toISOString(),
    providerId: "mock",
    feedInstanceId: "feed-1",
    rawSymbol: "EURUSD",
    ...change,
  };
}

describe("Quote store", () => {
  it("accepts exact decimal strings without a persistence dependency", () => {
    const quotes = store();
    const result = quotes.accept(tick({ bid: "1.1234500", ask: "1.1234600" }), NOW);
    expect(result).toMatchObject({
      accepted: true,
      quote: { bid: "1.12345", ask: "1.12346", normalizedSequence: 1n },
    });
    expect(quotes.get("EURUSD")).toMatchObject({ bid: "1.12345", ask: "1.12346" });
  });

  it.each([
    ["unknown symbol", { symbol: "BTCUSD" }, "UNKNOWN_SYMBOL"],
    ["NaN-like price", { bid: "NaN" }, "INVALID_PRICE"],
    ["noncanonical price", { bid: "1e-3" }, "INVALID_PRICE"],
    ["zero bid", { bid: "0" }, "NON_POSITIVE_PRICE"],
    ["negative ask", { ask: "-1" }, "NON_POSITIVE_PRICE"],
    ["inverted spread", { bid: "1.2", ask: "1.1" }, "INVERTED_SPREAD"],
    ["invalid provider time", { providerTimestamp: "invalid" }, "INVALID_TIMESTAMP"],
    ["invalid receipt time", { receivedTimestamp: "invalid" }, "INVALID_TIMESTAMP"],
    ["future provider time", { providerTimestamp: "2026-09-03T12:00:05.001Z" }, "FUTURE_TIMESTAMP"],
    ["stale provider time", { providerTimestamp: "2026-09-03T11:59:29.999Z" }, "STALE"],
  ] as const)("rejects %s", (_label, change, reason) => {
    expect(store().accept(tick(change), NOW)).toEqual({ accepted: false, reason });
  });

  it("uses a new feed's first quote as its ordering baseline", () => {
    const quotes = store();
    expect(
      quotes.accept(tick({ providerTimestamp: "2026-09-03T12:00:00.000Z" }), NOW),
    ).toMatchObject({ accepted: true, quote: { normalizedSequence: 1n } });
    expect(
      quotes.accept(
        tick({
          bid: "1.10020",
          ask: "1.10030",
          providerTimestamp: "2026-09-03T11:59:59.900Z",
          feedInstanceId: "feed-2",
        }),
        NOW,
      ),
    ).toMatchObject({
      accepted: true,
      quote: { feedInstanceId: "feed-2", normalizedSequence: 1n },
    });
  });

  it("applies ordering and duplicate policy within the current feed", () => {
    const quotes = store();
    expect(quotes.accept(tick({ feedInstanceId: "feed-2" }), NOW)).toMatchObject({
      accepted: true,
    });
    expect(
      quotes.accept(
        tick({
          bid: "1.10020",
          ask: "1.10030",
          providerTimestamp: "2026-09-03T11:59:59.950Z",
          feedInstanceId: "feed-2",
        }),
        NOW,
      ),
    ).toMatchObject({ accepted: true, quote: { normalizedSequence: 2n } });
    expect(
      quotes.accept(
        tick({
          providerTimestamp: "2026-09-03T11:59:59.925Z",
          receivedTimestamp: "2026-09-03T12:00:00.002Z",
          feedInstanceId: "feed-2",
        }),
        NOW,
      ),
    ).toEqual({ accepted: false, reason: "OUT_OF_ORDER" });
    expect(
      quotes.accept(
        tick({
          bid: "1.10020",
          ask: "1.10030",
          providerTimestamp: "2026-09-03T11:59:59.950Z",
          feedInstanceId: "feed-2",
        }),
        NOW,
      ),
    ).toEqual({ accepted: false, reason: "DUPLICATE" });
    expect(
      quotes.accept(
        tick({
          bid: "1.10040",
          ask: "1.10050",
          providerTimestamp: "2026-09-03T11:59:59.950Z",
          feedInstanceId: "feed-2",
        }),
        NOW,
      ),
    ).toMatchObject({ accepted: true, quote: { normalizedSequence: 3n } });
  });

  it("scopes normalized sequence by provider, feed instance and canonical symbol", () => {
    const quotes = store();
    expect(quotes.accept(tick(), NOW)).toMatchObject({
      accepted: true,
      quote: { normalizedSequence: 1n },
    });
    expect(
      quotes.accept(
        tick({
          bid: "1.10020",
          ask: "1.10030",
          providerTimestamp: "2026-09-03T12:00:00.000Z",
          feedInstanceId: "feed-2",
        }),
        NOW,
      ),
    ).toMatchObject({ accepted: true, quote: { normalizedSequence: 1n } });
  });

  it("keeps quote and sequence state bounded across repeated feed changes", () => {
    const quotes = store();
    for (let reconnect = 1; reconnect <= 1_000; reconnect += 1) {
      expect(quotes.accept(tick({ feedInstanceId: `feed-${reconnect}` }), NOW)).toMatchObject({
        accepted: true,
        quote: { normalizedSequence: 1n },
      });
    }

    expect(quotes.size).toBe(1);
    expect(quotes.get("EURUSD")).toMatchObject({
      feedInstanceId: "feed-1000",
      normalizedSequence: 1n,
    });
  });

  it("flags abnormal spread and jumps without dropping legitimate gaps", () => {
    const quotes = store();
    expect(quotes.accept(tick(), NOW)).toMatchObject({ accepted: true });
    const result = quotes.accept(
      tick({
        bid: "2",
        ask: "2.1",
        providerTimestamp: "2026-09-03T12:00:00.000Z",
      }),
      NOW,
    );
    expect(result).toMatchObject({
      accepted: true,
      quote: { qualityFlags: ["ABNORMAL_SPREAD", "ABNORMAL_JUMP"] },
    });
  });

  it("uses independent Forex, Metal and Index thresholds for acceptance and freshness", () => {
    const quotes = store({ EURUSD: 10_000, XAUUSD: 20_000, NAS100: 40_000 });

    expect(
      quotes.accept(
        tick({
          symbol: "EURUSD",
          providerTimestamp: "2026-09-03T11:59:49.999Z",
          receivedTimestamp: "2026-09-03T11:59:49.999Z",
        }),
        NOW,
      ),
    ).toEqual({ accepted: false, reason: "STALE" });
    expect(
      quotes.accept(
        tick({
          symbol: "XAUUSD",
          rawSymbol: "XAUUSD",
          bid: "2000",
          ask: "2000.1",
          providerTimestamp: "2026-09-03T11:59:40.000Z",
          receivedTimestamp: "2026-09-03T11:59:40.000Z",
        }),
        NOW,
      ),
    ).toMatchObject({ accepted: true });
    expect(
      quotes.accept(
        tick({
          symbol: "NAS100",
          rawSymbol: "NAS100",
          bid: "20000",
          ask: "20000.1",
          providerTimestamp: "2026-09-03T11:59:20.000Z",
          receivedTimestamp: "2026-09-03T11:59:20.000Z",
        }),
        NOW,
      ),
    ).toMatchObject({ accepted: true });

    expect(quotes.isFresh("XAUUSD", NOW, "feed-1")).toBe(true);
    expect(quotes.isFresh("NAS100", NOW, "feed-1")).toBe(true);
    expect(quotes.isFresh("XAUUSD", new Date(NOW.getTime() + 1), "feed-1")).toBe(false);
    expect(quotes.isFresh("NAS100", new Date(NOW.getTime() + 1), "feed-1")).toBe(false);
  });
});
