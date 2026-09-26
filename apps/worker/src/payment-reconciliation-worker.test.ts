import { afterEach, describe, expect, it, vi } from "vitest";
import { PaymentReconciliationWorker } from "./payment-reconciliation-worker.js";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("PaymentReconciliationWorker", () => {
  it("calls the internal reconciliation endpoint immediately and on schedule", async () => {
    vi.useFakeTimers();
    const fetchImplementation = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ data: { claimed: 2, succeeded: 2, failed: 0 } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const worker = new PaymentReconciliationWorker(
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
      "http://api.example.test/api/v1/internal/payments/reconcile",
    );
    expect(fetchImplementation.mock.calls[0]?.[1]).toMatchObject({
      method: "POST",
      headers: { authorization: "Bearer internal-secret" },
    });
    expect(info).toHaveBeenCalledWith(
      JSON.stringify({
        event: "payment_reconciliation_completed",
        claimed: 2,
        succeeded: 2,
        failed: 0,
      }),
    );

    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchImplementation).toHaveBeenCalledTimes(2);
    worker.stop();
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
    const worker = new PaymentReconciliationWorker(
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
      JSON.stringify({ event: "payment_reconciliation_failed", error: "AbortError" }),
    );
    expect(JSON.stringify(error.mock.calls)).not.toContain("internal-secret");

    await vi.advanceTimersByTimeAsync(1_000);
    expect(fetchImplementation).toHaveBeenCalledTimes(2);
    worker.stop();
  });
});
