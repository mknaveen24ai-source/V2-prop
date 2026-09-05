import { describe, expect, it } from "vitest";
import { MockMarketDataProvider } from "./mock-market-data-provider.js";

describe("Mock market-data provider", () => {
  it("supports deterministic subscriptions, ticks and reconnects", async () => {
    const provider = new MockMarketDataProvider();
    const received: string[] = [];
    provider.onTick((tick) => {
      received.push(`${tick.feedInstanceId}:${tick.symbol}:${tick.bid}`);
    });
    await provider.subscribe(["EURUSD", "EURUSD"]);
    await provider.connect();
    await provider.emitTick({
      symbol: "EURUSD",
      rawSymbol: "EURUSD",
      bid: "1.10000",
      ask: "1.10010",
      providerTimestamp: "2026-09-03T12:00:00.000Z",
      receivedTimestamp: "2026-09-03T12:00:00.001Z",
    });
    provider.simulateRecovering();
    provider.simulateReconnect();
    await provider.emitTick({
      symbol: "EURUSD",
      rawSymbol: "EURUSD",
      bid: "1.10020",
      ask: "1.10030",
      providerTimestamp: "2026-09-03T12:00:01.000Z",
      receivedTimestamp: "2026-09-03T12:00:01.001Z",
    });

    expect(provider.status().desiredSubscriptions).toEqual(["EURUSD"]);
    expect(received).toEqual(["mock-1:EURUSD:1.10000", "mock-2:EURUSD:1.10020"]);
  });

  it("uses canonical alias-sensitive symbols for subscriptions and tick delivery", async () => {
    const provider = new MockMarketDataProvider();
    const received: string[] = [];
    provider.onTick((tick) => {
      received.push(tick.symbol);
    });
    await provider.subscribe(["NAS100", "GER40", "FRA40"]);
    await provider.connect();

    for (const symbol of ["NAS100", "GER40", "FRA40"] as const) {
      await provider.emitTick({
        symbol,
        rawSymbol: symbol,
        bid: "100",
        ask: "100.1",
        providerTimestamp: "2026-09-03T12:00:00.000Z",
        receivedTimestamp: "2026-09-03T12:00:00.001Z",
      });
    }

    expect(provider.status()).toMatchObject({
      desiredSubscriptions: ["FRA40", "GER40", "NAS100"],
      activeSubscriptions: ["FRA40", "GER40", "NAS100"],
    });
    expect(received).toEqual(["NAS100", "GER40", "FRA40"]);
  });
});
