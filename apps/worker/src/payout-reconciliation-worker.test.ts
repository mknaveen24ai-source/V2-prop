import { afterEach, describe, expect, it, vi } from "vitest";
import { PayoutReconciliationWorker } from "./payout-reconciliation-worker.js";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("PayoutReconciliationWorker", () => {
  it("calls the internal reconciliation endpoint immediately and on schedule", async () => {
    vi.useFakeTimers();
    const fetchImplementation = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          data: {
            claimed: 2,
            matched: 1,
            mismatched: 1,
            pending: 0,
            sourceUnavailable: 0,
            skipped: 0,
            failed: 0,
          },
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      ),
    );
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const worker = new PayoutReconciliationWorker(
      "http://api.example.test/api/v1",
      "internal-secret",
      5_000,
      60_000,
      fetchImplementation,
    );

    worker.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchImplementation).toHaveBeenCalledOnce();
    expect(fetchImplementation.mock.calls[0]?.[0]).toBe(
      "http://api.example.test/api/v1/internal/payouts/reconcile",
    );
    expect(fetchImplementation.mock.calls[0]?.[1]).toMatchObject({
      method: "POST",
      headers: { authorization: "Bearer internal-secret" },
    });
    expect(info).toHaveBeenCalledWith(
      JSON.stringify({
        event: "payout_reconciliation_completed",
        claimed: 2,
        matched: 1,
        mismatched: 1,
        pending: 0,
        sourceUnavailable: 0,
        skipped: 0,
        failed: 0,
      }),
    );

    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchImplementation).toHaveBeenCalledTimes(2);
    await worker.stop();
  });

  it("prevents overlap, applies a timeout, and logs no credential-bearing error detail", async () => {
    vi.useFakeTimers();
    const fetchImplementation = vi.fn<typeof fetch>(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(Object.assign(new Error("Bearer internal-secret"), { name: "AbortError" }));
          });
        }),
    );
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const worker = new PayoutReconciliationWorker(
      "http://api.example.test/api/v1",
      "internal-secret",
      5_000,
      1_000,
      fetchImplementation,
    );

    worker.start();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(fetchImplementation).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(error).toHaveBeenCalledWith(
      JSON.stringify({ event: "payout_reconciliation_failed", error: "AbortError" }),
    );
    expect(JSON.stringify(error.mock.calls)).not.toContain("internal-secret");

    await vi.advanceTimersByTimeAsync(1_000);
    expect(fetchImplementation).toHaveBeenCalledTimes(2);
    // The second call is still in flight: stop() waits for it (here until its timeout aborts it).
    const stopped = worker.stop();
    await vi.advanceTimersByTimeAsync(5_000);
    await stopped;
  });

  it("R-03: stop() waits for an in-progress call to finish and starts no further call", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    let finish: (response: Response) => void = () => undefined;
    const fetchImplementation = vi.fn<typeof fetch>(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
    const worker = new PayoutReconciliationWorker(
      "http://api.test/api/v1",
      "internal-secret",
      30_000,
      60_000,
      fetchImplementation,
    );
    worker.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchImplementation).toHaveBeenCalledOnce();
    let stopped = false;
    const stopping = worker.stop().then(() => {
      stopped = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(stopped).toBe(false);
    finish(
      new Response(
        JSON.stringify({
          data: {
            claimed: 1,
            matched: 1,
            mismatched: 0,
            pending: 0,
            sourceUnavailable: 0,
            skipped: 0,
            failed: 0,
          },
        }),
        {
          status: 200,
        },
      ),
    );
    await stopping;
    expect(stopped).toBe(true);
    await vi.advanceTimersByTimeAsync(180_000);
    expect(fetchImplementation).toHaveBeenCalledOnce();
  });
});
