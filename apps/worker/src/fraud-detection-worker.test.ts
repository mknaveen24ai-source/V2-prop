import { afterEach, describe, expect, it, vi } from "vitest";
import { FraudDetectionWorker } from "./fraud-detection-worker.js";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const POOL = { pool: {} as never };
const IDENTITY_OK = new Response(
  JSON.stringify({
    data: {
      skipped: false,
      sync: { decryptFailures: 2, email: 9 },
      linkage: { linkedClusters: 3, identityLinkFlags: 3, capitalFlags: 1 },
    },
  }),
  { status: 200, headers: { "content-type": "application/json" } },
);
const CORRELATION_OK = {
  skipped: false,
  candidatePairs: 4,
  matchesEvaluated: 9,
  flagsCreated: 2,
  flagsByType: { OWN_ACCOUNT_HEDGING: 1, CROSS_ACCOUNT_HEDGING: 1, CROSS_ACCOUNT_COPY: 0 },
  matchRowsTruncated: false,
} as const;

describe("FraudDetectionWorker", () => {
  it("asks the API for the identity scan, then correlates trades, immediately and on schedule", async () => {
    vi.useFakeTimers();
    const order: string[] = [];
    const fetchImplementation = vi.fn<typeof fetch>().mockImplementation(() => {
      order.push("identity");
      return Promise.resolve(IDENTITY_OK.clone());
    });
    const correlate = vi.fn().mockImplementation(() => {
      order.push("correlation");
      return Promise.resolve(CORRELATION_OK);
    });
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const worker = new FraudDetectionWorker(
      POOL,
      "http://api.example.test/api/v1",
      "internal-secret",
      5_000,
      60_000,
      fetchImplementation,
      correlate,
    );

    worker.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual(["identity", "correlation"]);
    expect(fetchImplementation.mock.calls[0]?.[0]).toBe(
      "http://api.example.test/api/v1/internal/fraud/identity-scan",
    );
    expect(fetchImplementation.mock.calls[0]?.[1]).toMatchObject({
      method: "POST",
      headers: { authorization: "Bearer internal-secret" },
    });
    expect(correlate).toHaveBeenCalledWith(POOL.pool);
    expect(info).toHaveBeenCalledWith(
      JSON.stringify({
        event: "fraud_identity_scan_completed",
        skipped: false,
        linkedClusters: 3,
        identityLinkFlags: 3,
        capitalFlags: 1,
        decryptFailures: 2,
      }),
    );
    expect(info).toHaveBeenCalledWith(
      JSON.stringify({
        event: "fraud_trade_correlation_completed",
        skipped: false,
        candidatePairs: 4,
        matchesEvaluated: 9,
        flagsCreated: 2,
        matchRowsTruncated: false,
      }),
    );

    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchImplementation).toHaveBeenCalledTimes(2);
    expect(correlate).toHaveBeenCalledTimes(2);
    await worker.stop();
  });

  it("a failing identity scan does not stop correlation; neither failure leaks details", async () => {
    const fetchImplementation = vi
      .fn<typeof fetch>()
      .mockRejectedValue(
        Object.assign(new Error("Bearer internal-secret"), { name: "FetchError" }),
      );
    const correlate = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error("SELECT secret FROM kyc"), { name: "DbError" }));
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const worker = new FraudDetectionWorker(
      POOL,
      "http://api.test/api/v1",
      "internal-secret",
      5_000,
      60_000,
      fetchImplementation,
      correlate,
    );
    await worker.runOnce();
    expect(correlate).toHaveBeenCalledOnce();
    expect(error).toHaveBeenCalledWith(
      JSON.stringify({ event: "fraud_identity_scan_failed", error: "FetchError" }),
    );
    expect(error).toHaveBeenCalledWith(
      JSON.stringify({ event: "fraud_trade_correlation_failed", error: "DbError" }),
    );
    expect(JSON.stringify(error.mock.calls)).not.toContain("internal-secret");
    expect(JSON.stringify(error.mock.calls)).not.toContain("SELECT");
  });

  it("treats an HTTP error from the API as a failed identity scan", async () => {
    const fetchImplementation = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("nope", { status: 503 }));
    const correlate = vi.fn().mockResolvedValue({ skipped: true, reason: "ALREADY_RUNNING" });
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const worker = new FraudDetectionWorker(
      POOL,
      "http://api.test/api/v1",
      "internal-secret",
      5_000,
      60_000,
      fetchImplementation,
      correlate,
    );
    await worker.runOnce();
    expect(error).toHaveBeenCalledWith(
      JSON.stringify({ event: "fraud_identity_scan_failed", error: "Error" }),
    );
    expect(info).toHaveBeenCalledWith(
      JSON.stringify({
        event: "fraud_trade_correlation_completed",
        skipped: true,
        reason: "ALREADY_RUNNING",
      }),
    );
  });

  it("applies a timeout to the API call and never overlaps two runs", async () => {
    vi.useFakeTimers();
    const fetchImplementation = vi.fn<typeof fetch>(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
          });
        }),
    );
    const correlate = vi.fn().mockResolvedValue(CORRELATION_OK);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const worker = new FraudDetectionWorker(
      POOL,
      "http://api.test/api/v1",
      "internal-secret",
      5_000,
      1_000,
      fetchImplementation,
      correlate,
    );
    worker.start();
    await vi.advanceTimersByTimeAsync(4_000);
    // Ticks at 1 s, 2 s, 3 s found the first run still waiting: no second call.
    expect(fetchImplementation).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(error).toHaveBeenCalledWith(
      JSON.stringify({ event: "fraud_identity_scan_failed", error: "AbortError" }),
    );
    expect(correlate).toHaveBeenCalledOnce();
    const stopped = worker.stop();
    await vi.advanceTimersByTimeAsync(5_000);
    await stopped;
  });

  it("R-03: stop() waits for a running scan and starts no further one", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    let finish: (response: Response) => void = () => undefined;
    const fetchImplementation = vi.fn<typeof fetch>(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
    const correlate = vi.fn().mockResolvedValue(CORRELATION_OK);
    const worker = new FraudDetectionWorker(
      POOL,
      "http://api.test/api/v1",
      "internal-secret",
      30_000,
      60_000,
      fetchImplementation,
      correlate,
    );
    worker.start();
    await vi.advanceTimersByTimeAsync(0);
    let stopped = false;
    const stopping = worker.stop().then(() => {
      stopped = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(stopped).toBe(false);
    finish(IDENTITY_OK.clone());
    await stopping;
    expect(stopped).toBe(true);
    // Stopping skipped the correlation step of the interrupted run, and nothing runs afterwards.
    expect(correlate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(180_000);
    expect(fetchImplementation).toHaveBeenCalledOnce();
  });

  it("R-09: ticks when the trade correlation succeeds, even if the identity scan fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const fetchImplementation = vi.fn<typeof fetch>().mockRejectedValue(new Error("api down"));
    const correlate = vi.fn().mockResolvedValue(CORRELATION_OK);
    const worker = new FraudDetectionWorker(
      POOL,
      "http://api",
      "s",
      1_000,
      60_000,
      fetchImplementation,
      correlate,
    );
    const onTick = vi.fn();
    worker.onTick = onTick;
    await worker.runOnce();
    expect(onTick).toHaveBeenCalledTimes(1);
  });

  it("R-09: does not tick when the trade correlation throws", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const fetchImplementation = vi
      .fn<typeof fetch>()
      .mockImplementation(() => Promise.resolve(IDENTITY_OK.clone()));
    const correlate = vi.fn().mockRejectedValue(new Error("db down"));
    const worker = new FraudDetectionWorker(
      POOL,
      "http://api",
      "s",
      1_000,
      60_000,
      fetchImplementation,
      correlate,
    );
    const onTick = vi.fn();
    worker.onTick = onTick;
    await worker.runOnce();
    expect(onTick).not.toHaveBeenCalled();
  });
});
