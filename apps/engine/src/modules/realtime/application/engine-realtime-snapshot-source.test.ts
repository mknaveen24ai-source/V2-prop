import { describe, expect, it } from "vitest";
import { createHydratedAccountFixture } from "../../runtime/domain/engine-hot-state.fixture.js";
import type { HydratedTradingAccount } from "../../runtime/domain/index.js";
import { EngineRealtimeSnapshotSource } from "./engine-realtime-snapshot-source.js";

function account(): HydratedTradingAccount {
  const base = createHydratedAccountFixture("account-1");
  return {
    ...base,
    positions: [{ ...base.positions[0]!, symbol: "EURGBP" }],
    riskAvailability: "AVAILABLE",
    riskAsOf: "2026-09-08T12:00:00.000Z",
  };
}

function harness(value = account()) {
  let ready = true;
  let quarantined = false;
  const unavailable = new Set<string>();
  const requested: string[] = [];
  const source = new EngineRealtimeSnapshotSource(
    {
      status: () => ({ ready, realtimeReady: true }),
      isAccountQuarantined: () => quarantined,
      hotState: {
        getAccount: (accountId) => (accountId === value.id ? value : undefined),
        accountIdsForUser: () => [value.id],
      },
    },
    {
      latestAcceptedQuote: () => undefined,
      requireTradableQuote: (symbol) => {
        requested.push(symbol);
        if (unavailable.has(symbol)) throw new Error(`${symbol} stale`);
        return {
          symbol,
          bid: "1",
          ask: "1.1",
          providerTimestamp: "2026-09-08T12:00:00.000Z",
          receivedTimestamp: "2026-09-08T12:00:00.000Z",
          providerId: "feed",
          feedInstanceId: "feed-1",
          rawSymbol: symbol,
          normalizedSequence: 1n,
          qualityFlags: [],
        };
      },
    },
  );
  return {
    source,
    requested,
    unavailable,
    setQuarantined: () => {
      quarantined = true;
    },
    setReady: (value: boolean) => {
      ready = value;
    },
  };
}

describe("[freshness fix] EngineRealtimeSnapshotSource live-risk freshness", () => {
  it("reports current authoritative risk as available with its calculation timestamp", () => {
    const test = harness();

    expect(test.source.riskFreshness("account-1")).toEqual({
      riskAvailability: "AVAILABLE",
      riskAsOf: "2026-09-08T12:00:00.000Z",
    });
    expect(test.requested.sort()).toEqual(["EURGBP", "GBPUSD"]);
  });

  it("reports risk unavailable when the Engine runtime is unavailable", () => {
    const test = harness();
    test.setReady(false);

    expect(test.source.riskFreshness("account-1")).toEqual({
      riskAvailability: "UNAVAILABLE",
      riskAsOf: "2026-09-08T12:00:00.000Z",
    });
    expect(test.requested).toEqual([]);
  });

  it("reports risk unavailable when the position mark quote is stale", () => {
    const test = harness();
    test.unavailable.add("EURGBP");

    expect(test.source.riskFreshness("account-1").riskAvailability).toBe("UNAVAILABLE");
  });

  it("reports risk unavailable when the P&L conversion quote is stale", () => {
    const test = harness();
    test.unavailable.add("GBPUSD");

    expect(test.source.riskFreshness("account-1").riskAvailability).toBe("UNAVAILABLE");
    expect(test.requested).toEqual(["EURGBP", "GBPUSD"]);
  });

  it("does not upgrade a hydrated unavailable snapshot merely because quotes are fresh", () => {
    const value = { ...account(), riskAvailability: "UNAVAILABLE" as const, riskAsOf: null };
    const test = harness(value);

    expect(test.source.riskFreshness("account-1")).toEqual({
      riskAvailability: "UNAVAILABLE",
      riskAsOf: null,
    });
    expect(test.requested).toEqual([]);
  });
});

it("does not expose quarantined financial risk as available while healthy accounts remain ready", () => {
  const test = harness();
  test.setQuarantined();
  expect(test.source.riskFreshness("account-1").riskAvailability).toBe("UNAVAILABLE");
  expect(test.requested).toEqual([]);
});
