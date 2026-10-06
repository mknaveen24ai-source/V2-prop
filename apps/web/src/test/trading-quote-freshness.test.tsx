import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SymbolWatchlist } from "../components/trading/symbol-watchlist";
import { TradingRealtimeStore } from "../lib/trading-realtime";
import type { TraderRealtimeQuote } from "@propfirm/contracts/trading";

afterEach(() => vi.useRealTimers());

describe("terminal symbol freshness", () => {
  it("expires stopped symbols independently, recovers on a fresh tick and marks disconnects unavailable", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-06T08:00:00Z"));
    vi.stubEnv("NEXT_PUBLIC_MARKET_DATA_STALE_METAL_MS", "5000");
    const store = new TradingRealtimeStore();
    store.setConnection("live");
    const quote = (symbol: TraderRealtimeQuote["symbol"]): TraderRealtimeQuote => ({
      symbol,
      bid: "1.1",
      ask: "1.2",
      sequence: "1",
      engineTimestamp: new Date().toISOString(),
      providerTimestamp: new Date().toISOString(),
    });
    store.apply({ v: 1, type: "QUOTE", quote: quote("EURUSD") });
    store.apply({ v: 1, type: "QUOTE", quote: quote("XAUUSD") });
    render(
      <SymbolWatchlist
        symbols={[
          {
            symbol: "EURUSD",
            assetClass: "FOREX",
            digits: 5,
            tickSize: "0.00001",
            enabled: true,
            orderTypes: ["MARKET"],
          },
          {
            symbol: "XAUUSD",
            assetClass: "METAL",
            digits: 2,
            tickSize: "0.01",
            enabled: true,
            orderTypes: ["MARKET"],
          },
        ]}
        selectedSymbol="EURUSD"
        onSelect={() => undefined}
        store={store}
      />,
    );
    expect(screen.queryByText("Stale")).not.toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(screen.getByRole("button", { name: /XAUUSD/ })).toHaveTextContent("Stale");
    expect(screen.getByRole("button", { name: /EURUSD/ })).not.toHaveTextContent("Stale");
    act(() => store.apply({ v: 1, type: "QUOTE", quote: quote("XAUUSD") }));
    expect(screen.queryByText("Stale")).not.toBeInTheDocument();
    act(() => {
      store.setConnection("reconnecting");
      store.clearLiveData();
    });
    expect(screen.getAllByText("Unavailable")).toHaveLength(2);
    expect(screen.getAllByText("—")).toHaveLength(4);
  });
});
