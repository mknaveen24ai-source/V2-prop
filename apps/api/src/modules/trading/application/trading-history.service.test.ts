import { describe, expect, it, vi } from "vitest";
import {
  HistoricalProviderError,
  type HistoricalBarsQuery,
  type HistoricalBarsResult,
} from "@propfirm/providers";
import { HistoricalBarsCache } from "./trading-history.service.js";

const query = Object.freeze({ symbol: "EURUSD", interval: "1h", limit: 300 } as const);

function resultFor(queryValue: HistoricalBarsQuery): HistoricalBarsResult {
  return Object.freeze({
    symbol: queryValue.symbol,
    interval: queryValue.interval,
    bars: Object.freeze([]),
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, reject, resolve };
}

function harness(
  now = { value: 0 },
  maxCompletedEntries = 512,
  ttlMilliseconds = 5_000,
  maxInFlightEntries = 512,
) {
  const getBars = vi
    .fn<(query: HistoricalBarsQuery) => Promise<HistoricalBarsResult>>()
    .mockImplementation((queryValue) => Promise.resolve(resultFor(queryValue)));
  const cache = new HistoricalBarsCache(
    { getBars },
    () => now.value,
    maxCompletedEntries,
    ttlMilliseconds,
    maxInFlightEntries,
  );
  return { getBars, cache, now };
}

describe("historical display cache", () => {
  it("keeps the same unresolved key coalesced when capacity is saturated", async () => {
    const test = harness({ value: 0 }, 2, 5_000, 3);
    const pending: Array<{
      operation: ReturnType<typeof deferred<HistoricalBarsResult>>;
      queryValue: HistoricalBarsQuery;
    }> = [];
    test.getBars.mockImplementation((queryValue) => {
      const operation = deferred<HistoricalBarsResult>();
      pending.push({ operation, queryValue });
      return operation.promise;
    });

    const first = test.cache.get(query);
    const secondKey = test.cache.get({ ...query, limit: 2 });
    const thirdKey = test.cache.get({ ...query, interval: "5m" });
    await vi.waitFor(() => expect(test.getBars).toHaveBeenCalledTimes(3));
    expect(test.cache.inFlightSize).toBe(3);

    const repeated = test.cache.get(query);
    expect(repeated).toBe(first);
    expect(test.getBars).toHaveBeenCalledTimes(3);

    for (const { operation, queryValue } of pending) {
      operation.resolve(resultFor(queryValue));
    }
    const [firstResult, repeatedResult] = await Promise.all([first, repeated, secondKey, thirdKey]);
    expect(firstResult).toEqual(repeatedResult);
    expect(test.getBars).toHaveBeenCalledTimes(3);
    expect(test.cache.inFlightSize).toBe(0);
    expect(test.cache.size).toBeLessThanOrEqual(2);
  });

  it("reuses an existing key and fails closed for a new key at the in-flight maximum", async () => {
    const test = harness({ value: 0 }, 2, 5_000, 2);
    const firstOperation = deferred<HistoricalBarsResult>();
    const secondOperation = deferred<HistoricalBarsResult>();
    test.getBars
      .mockImplementationOnce(() => firstOperation.promise)
      .mockImplementationOnce(() => secondOperation.promise);

    const first = test.cache.get(query);
    const second = test.cache.get({ ...query, limit: 2 });
    await vi.waitFor(() => expect(test.getBars).toHaveBeenCalledTimes(2));
    const repeated = test.cache.get(query);
    expect(repeated).toBe(first);
    await expect(test.cache.get({ ...query, interval: "5m" })).rejects.toMatchObject({
      code: "UNAVAILABLE",
      name: "HistoricalProviderError",
    });
    expect(test.getBars).toHaveBeenCalledTimes(2);
    expect(test.cache.inFlightSize).toBe(2);

    firstOperation.resolve(resultFor(query));
    secondOperation.resolve(resultFor({ ...query, limit: 2 }));
    await Promise.all([first, repeated, second]);
    expect(test.cache.inFlightSize).toBe(0);
  });

  it("coalesces a failure, removes it, and permits one fresh retry", async () => {
    const test = harness();
    const failedOperation = deferred<HistoricalBarsResult>();
    test.getBars.mockImplementationOnce(() => failedOperation.promise);

    const first = test.cache.get(query);
    const repeated = test.cache.get(query);
    expect(repeated).toBe(first);
    await vi.waitFor(() => expect(test.getBars).toHaveBeenCalledTimes(1));
    failedOperation.reject(new HistoricalProviderError("UNAVAILABLE"));
    const failures = await Promise.allSettled([first, repeated]);
    for (const failure of failures) {
      expect(failure.status).toBe("rejected");
      if (failure.status !== "rejected") throw new Error("Expected shared rejection");
      const reason: unknown = failure.reason;
      expect(reason).toBeInstanceOf(HistoricalProviderError);
      expect(reason).toMatchObject({ code: "UNAVAILABLE" });
    }
    expect(test.cache.inFlightSize).toBe(0);

    await expect(test.cache.get(query)).resolves.toEqual(resultFor(query));
    expect(test.getBars).toHaveBeenCalledTimes(2);
  });

  it("moves shared success into the completed cache and refreshes after five seconds", async () => {
    const test = harness();
    const operation = deferred<HistoricalBarsResult>();
    test.getBars.mockImplementationOnce(() => operation.promise);
    const first = test.cache.get(query);
    const repeated = test.cache.get(query);
    expect(repeated).toBe(first);
    operation.resolve(resultFor(query));
    const [a, b] = await Promise.all([first, repeated]);
    expect(a).toEqual(b);
    expect(test.getBars).toHaveBeenCalledTimes(1);
    expect(test.cache.inFlightSize).toBe(0);
    expect(test.cache.size).toBe(1);
    await test.cache.get(query);
    expect(test.getBars).toHaveBeenCalledTimes(1);
    test.now.value = 5000;
    await test.cache.get(query);
    expect(test.getBars).toHaveBeenCalledTimes(2);
  });

  it("separates symbol, interval, and limit", async () => {
    const test = harness();
    await Promise.all([
      test.cache.get(query),
      test.cache.get({ ...query, limit: 2 }),
      test.cache.get({ ...query, interval: "5m" }),
      test.cache.get({ ...query, symbol: "GBPUSD" }),
    ]);
    expect(test.getBars).toHaveBeenCalledTimes(4);
  });

  it("bounds completed entries without disturbing in-flight work", async () => {
    const test = harness({ value: 0 }, 2, 5_000, 2);
    const activeOperation = deferred<HistoricalBarsResult>();
    test.getBars.mockImplementation((queryValue) =>
      queryValue.limit === 99 ? activeOperation.promise : Promise.resolve(resultFor(queryValue)),
    );

    await test.cache.get(query);
    await test.cache.get({ ...query, limit: 2 });
    expect(test.cache.size).toBe(2);

    const active = test.cache.get({ ...query, limit: 99 });
    await vi.waitFor(() => expect(test.cache.inFlightSize).toBe(1));
    await test.cache.get({ ...query, symbol: "GBPUSD" });
    expect(test.cache.size).toBe(2);

    const repeatedActive = test.cache.get({ ...query, limit: 99 });
    expect(repeatedActive).toBe(active);
    expect(test.cache.inFlightSize).toBe(1);
    expect(test.getBars).toHaveBeenCalledTimes(4);

    await test.cache.get(query);
    expect(test.getBars).toHaveBeenCalledTimes(5);
    expect(test.cache.inFlightSize).toBe(1);
    activeOperation.resolve(resultFor({ ...query, limit: 99 }));
    await Promise.all([active, repeatedActive]);
    expect(test.cache.inFlightSize).toBe(0);
    expect(test.cache.size).toBeLessThanOrEqual(2);
  });
});
