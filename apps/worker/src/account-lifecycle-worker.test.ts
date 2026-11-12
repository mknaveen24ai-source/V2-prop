import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AccountLifecycleApiClient,
  AccountLifecycleSweepSummary,
} from "./account-lifecycle-api.client.js";
import { AccountLifecycleWorker } from "./account-lifecycle-worker.js";

const summary = (overrides: Partial<AccountLifecycleSweepSummary> = {}) => ({
  examined: 1,
  terminalized: 0,
  expiryMaterialized: 0,
  expiryAlreadyRecorded: 0,
  extendedOrRenewed: 1,
  holdReleased: 0,
  alreadyTerminal: 0,
  skippedLocked: 0,
  unresolvedCoverage: 0,
  failed: 0,
  maxLagSeconds: null,
  more: false,
  ...overrides,
});
const clientWith = (sweep: AccountLifecycleApiClient["sweep"]) => ({ sweep: vi.fn(sweep) });

describe("AccountLifecycleWorker", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("runs a single batch when the API reports nothing more", async () => {
    const client = clientWith(() => Promise.resolve(summary()));
    const result = await new AccountLifecycleWorker(client).runOnce();
    expect(result).toEqual([summary()]);
    expect(client.sweep).toHaveBeenCalledExactlyOnceWith(50);
  });

  it("repeats while more is true, bounded by maxBatches", async () => {
    const client = clientWith(() => Promise.resolve(summary({ more: true })));
    const result = await new AccountLifecycleWorker(client).runOnce(10, 3);
    expect(result).toHaveLength(3);
    expect(client.sweep).toHaveBeenCalledTimes(3);
    expect(client.sweep).toHaveBeenNthCalledWith(1, 10);
  });

  it("stops repeating as soon as a batch reports no more work", async () => {
    const client = clientWith(() => Promise.resolve(summary({ more: false })));
    client.sweep
      .mockResolvedValueOnce(summary({ more: true }))
      .mockResolvedValueOnce(summary({ more: false }));
    expect(await new AccountLifecycleWorker(client).runOnce(5, 5)).toHaveLength(2);
    expect(client.sweep).toHaveBeenCalledTimes(2);
  });

  it("logs lag as a safe aggregate and acts on nothing else", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const client = clientWith(() => Promise.resolve(summary({ maxLagSeconds: 42 })));
    await new AccountLifecycleWorker(client).runOnce();
    expect(info).toHaveBeenCalledExactlyOnceWith("ACCOUNT_LIFECYCLE_LAG_SECONDS", 42);
  });

  it("does not overlap: a second runOnce while one is running does nothing", async () => {
    let release: (value: AccountLifecycleSweepSummary) => void = () => undefined;
    const client = clientWith(() => new Promise((resolve) => (release = resolve)));
    const worker = new AccountLifecycleWorker(client);
    const first = worker.runOnce();
    expect(await worker.runOnce()).toEqual([]);
    expect(client.sweep).toHaveBeenCalledOnce();
    release(summary());
    expect(await first).toHaveLength(1);
    // The guard resets, so the next tick may run again.
    client.sweep.mockResolvedValue(summary());
    expect(await worker.runOnce()).toHaveLength(1);
  });

  it("resets the overlap guard after a failed sweep", async () => {
    const client = clientWith(() => Promise.resolve(summary()));
    client.sweep.mockRejectedValueOnce(new Error("ACCOUNT_LIFECYCLE_API_503"));
    const worker = new AccountLifecycleWorker(client);
    await expect(worker.runOnce()).rejects.toThrow("ACCOUNT_LIFECYCLE_API_503");
    expect(await worker.runOnce()).toHaveLength(1);
  });

  it("start() ticks on the interval, logs the single failure code and retries next tick", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const client = clientWith(() => Promise.resolve(summary()));
    client.sweep.mockRejectedValueOnce(new Error("secret detail"));
    const worker = new AccountLifecycleWorker(client, 1000);
    worker.start();
    worker.start(); // idempotent: one timer only
    await vi.advanceTimersByTimeAsync(1000);
    expect(error).toHaveBeenCalledExactlyOnceWith("ACCOUNT_LIFECYCLE_WORKER_FAILED");
    await vi.advanceTimersByTimeAsync(1000);
    expect(client.sweep).toHaveBeenCalledTimes(2);
    await worker.stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(client.sweep).toHaveBeenCalledTimes(2);
  });

  it("stop() drains the running batch and starts no further batch", async () => {
    let release: (value: AccountLifecycleSweepSummary) => void = () => undefined;
    const client = clientWith(() => new Promise((resolve) => (release = resolve)));
    const worker = new AccountLifecycleWorker(client);
    const running = worker.runOnce(5, 5);
    let stopped = false;
    const stopping = worker.stop().then(() => (stopped = true));
    await Promise.resolve();
    expect(stopped).toBe(false);
    release(summary({ more: true }));
    await stopping;
    expect(stopped).toBe(true);
    expect(await running).toHaveLength(1);
    expect(client.sweep).toHaveBeenCalledOnce();
  });

  it("takes only an API client: no DatabaseClient parameter and no SQL in the source", () => {
    expect(AccountLifecycleWorker.length).toBe(1);
    const source = readFileSync(new URL("./account-lifecycle-worker.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/@propfirm\/database|DatabaseClient|\.query\(/);
    expect(source).not.toMatch(/\b(?:SELECT|INSERT|UPDATE|DELETE)\b/);
  });

  it("R-09: ticks after a completed sweep and does not tick when the client throws", async () => {
    const ok = new AccountLifecycleWorker(clientWith(() => Promise.resolve(summary())));
    const okTick = vi.fn();
    ok.onTick = okTick;
    await ok.runOnce();
    expect(okTick).toHaveBeenCalledTimes(1);
    const failing = new AccountLifecycleWorker(clientWith(() => Promise.reject(new Error("api"))));
    const failTick = vi.fn();
    failing.onTick = failTick;
    await expect(failing.runOnce()).rejects.toThrow("api");
    expect(failTick).not.toHaveBeenCalled();
  });
});
