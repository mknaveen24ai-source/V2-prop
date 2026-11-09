import { afterEach, describe, expect, it, vi } from "vitest";
import { HttpChallengeCompletionApiClient } from "./challenge-completion-api.client.js";

describe("Challenge completion API client", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("sends only attempt identity through the authenticated internal command", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(JSON.stringify({ data: { type: "NOT_ELIGIBLE" } }), { status: 200 }),
      );
    vi.stubGlobal("fetch", fetcher);
    const client = new HttpChallengeCompletionApiClient(
      "http://api.test/api/v1",
      "internal-secret",
      1000,
    );
    expect(await client.evaluate("attempt/id")).toBe("NOT_ELIGIBLE");
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, request] = fetcher.mock.calls[0]!;
    expect(url).toBe(
      "http://api.test/api/v1/internal/challenges/attempts/attempt%2Fid/evaluate-completion",
    );
    expect(request?.method).toBe("POST");
    expect(request?.headers).toEqual({ authorization: "Bearer internal-secret" });
    expect(request?.signal).toBeInstanceOf(AbortSignal);
  });
  it.each([
    "REQUESTED",
    "REPLAYED",
    "NOT_ELIGIBLE",
    "UNRESOLVED_DEADLINE_TIE",
    "QUALIFIED",
    "LIQUIDATION_PENDING",
    "RISK_BLOCKED",
    "REVIEW_REQUIRED",
  ])("accepts the %s result", async (type) => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: { type } }), { status: 200 })),
    );
    await expect(
      new HttpChallengeCompletionApiClient("http://api.test", "secret", 1000).evaluate("attempt"),
    ).resolves.toBe(type);
  });
  it.each([
    { data: { type: "ELIGIBLE" } },
    { data: { type: "UNRESOLVED_TERMINAL_BREACH_TIE" } },
    {},
    { data: null },
  ])("rejects invalid success responses", async (body) => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status: 200 })),
    );
    await expect(
      new HttpChallengeCompletionApiClient("http://api.test", "secret", 1000).evaluate("attempt"),
    ).rejects.toThrow("CHALLENGE_COMPLETION_API_RESPONSE_INVALID");
  });
  it("fails closed on API errors", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("unavailable", { status: 503 })));
    await expect(
      new HttpChallengeCompletionApiClient("http://api.test", "secret", 1000).evaluate("attempt"),
    ).rejects.toThrow("CHALLENGE_COMPLETION_API_503");
  });
});
