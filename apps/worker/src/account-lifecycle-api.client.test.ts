import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HttpAccountLifecycleApiClient } from "./account-lifecycle-api.client.js";

const summary = {
  examined: 3,
  terminalized: 1,
  expiryMaterialized: 1,
  expiryAlreadyRecorded: 0,
  extendedOrRenewed: 1,
  holdReleased: 0,
  alreadyTerminal: 0,
  skippedLocked: 0,
  unresolvedCoverage: 0,
  failed: 0,
  maxLagSeconds: 12,
  more: true,
};
const ok = (data: unknown = summary) =>
  new Response(JSON.stringify({ data }), { status: 200, headers: { "content-type": "json" } });
const client = () => new HttpAccountLifecycleApiClient("http://api.test/api/v1", "secret", 1000);

describe("Account lifecycle API client", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** Runs `sweep` while advancing the retry back-off timers. */
  async function settle<T>(promise: Promise<T>): Promise<T> {
    const guarded = promise.then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    await vi.advanceTimersByTimeAsync(5000);
    const outcome = await guarded;
    if ("error" in outcome) throw outcome.error;
    return outcome.value;
  }

  it("posts the limit to the authenticated internal sweep and returns the validated summary", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(ok());
    vi.stubGlobal("fetch", fetcher);
    expect(await settle(client().sweep(25))).toEqual(summary);
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, request] = fetcher.mock.calls[0]!;
    expect(url).toBe("http://api.test/api/v1/internal/account-lifecycle/sweep");
    expect(request?.method).toBe("POST");
    expect(request?.headers).toEqual({
      authorization: "Bearer secret",
      "content-type": "application/json",
    });
    expect(request?.body).toBe('{"limit":25}');
    expect(request?.signal).toBeInstanceOf(AbortSignal);
  });

  it("RV5-1: treats an omitted holdReleased counter as zero", async () => {
    const withoutHoldReleased: Record<string, unknown> = { ...summary };
    delete withoutHoldReleased["holdReleased"];
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(ok(withoutHoldReleased)));
    expect(await settle(client().sweep(1))).toEqual({ ...summary, holdReleased: 0 });
  });

  it("RV5-1: still requires every other counter", async () => {
    const withoutExamined: Record<string, unknown> = { ...summary };
    delete withoutExamined["examined"];
    const fetcher = vi.fn().mockResolvedValue(ok(withoutExamined));
    vi.stubGlobal("fetch", fetcher);
    await expect(settle(client().sweep(1))).rejects.toThrow(
      "ACCOUNT_LIFECYCLE_API_RESPONSE_INVALID",
    );
  });

  it("accepts a null lag", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(ok({ ...summary, maxLagSeconds: null })));
    expect((await settle(client().sweep(1))).maxLagSeconds).toBeNull();
  });

  it.each([429, 500, 502, 503])("retries on %i and succeeds", async (status) => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("busy", { status }))
      .mockResolvedValueOnce(ok());
    vi.stubGlobal("fetch", fetcher);
    expect(await settle(client().sweep(5))).toEqual(summary);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("retries a network failure and succeeds on the third attempt", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce(ok());
    vi.stubGlobal("fetch", fetcher);
    expect(await settle(client().sweep(5))).toEqual(summary);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("uses 250 ms then 500 ms back-off between the three attempts", async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("fetch failed"));
    vi.stubGlobal("fetch", fetcher);
    const outcome = client()
      .sweep(5)
      .then(
        () => "resolved",
        (error: unknown) => (error as Error).message,
      );
    await vi.advanceTimersByTimeAsync(249);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetcher).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(499);
    expect(fetcher).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(await outcome).toBe("fetch failed");
  });

  it("gives up after three attempts and surfaces the last status code", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response("down", { status: 503 }));
    vi.stubGlobal("fetch", fetcher);
    await expect(settle(client().sweep(5))).rejects.toThrow("ACCOUNT_LIFECYCLE_API_503");
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it.each([400, 401, 403, 404, 422])("does not retry a %i", async (status) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response("no", { status }));
    vi.stubGlobal("fetch", fetcher);
    await expect(settle(client().sweep(5))).rejects.toThrow(
      `ACCOUNT_LIFECYCLE_API_${status.toString()}`,
    );
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it.each([
    {},
    { data: null },
    { data: { ...summary, examined: -1 } },
    { data: { ...summary, terminalized: 1.5 } },
    { data: { ...summary, failed: "0" } },
    { data: { ...summary, holdReleased: -1 } },
    { data: { ...summary, holdReleased: "1" } },
    { data: { ...summary, holdReleased: null } },
    { data: { ...summary, holdReleased: 1.5 } },
    { data: { ...summary, failed: Number.MAX_SAFE_INTEGER + 2 } },
    { data: { ...summary, maxLagSeconds: -1 } },
    { data: { ...summary, maxLagSeconds: "3" } },
    { data: { ...summary, more: "yes" } },
    { data: { examined: 0 } },
  ])("rejects the invalid success response %j without retrying", async (body) => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify(body), { status: 200 }));
    vi.stubGlobal("fetch", fetcher);
    await expect(settle(client().sweep(5))).rejects.toThrow(
      "ACCOUNT_LIFECYCLE_API_RESPONSE_INVALID",
    );
    expect(fetcher).toHaveBeenCalledOnce();
  });
});
