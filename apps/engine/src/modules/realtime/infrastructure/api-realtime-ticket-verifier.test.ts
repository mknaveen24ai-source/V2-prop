import { describe, expect, it, vi } from "vitest";
import { ApiRealtimeTicketVerifier } from "./api-realtime-ticket-verifier.js";

const OPTIONS = Object.freeze({
  apiBaseUrl: "http://api.internal/api/v1",
  authSecret: "internal-secret",
  requestTimeoutMilliseconds: 100,
});

describe("ApiRealtimeTicketVerifier", () => {
  it("sends the opaque ticket only in an authenticated internal POST body", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ data: { userId: "user-1" } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const verifier = new ApiRealtimeTicketVerifier(OPTIONS, request);

    await expect(verifier.consume("opaque-ticket")).resolves.toEqual({ userId: "user-1" });
    expect(request).toHaveBeenCalledOnce();
    const [url, init] = request.mock.calls[0]!;
    expect(url).toBe("http://api.internal/api/v1/internal/realtime/tickets/consume");
    if (typeof url !== "string") throw new Error("Expected a string URL");
    expect(init?.method).toBe("POST");
    expect(init?.headers).toMatchObject({ authorization: "Bearer internal-secret" });
    expect(init?.body).toBe(JSON.stringify({ ticket: "opaque-ticket" }));
    expect(url).not.toContain("opaque-ticket");
  });

  it("fails closed on rejection, malformed responses, or dependency failure", async () => {
    for (const response of [
      Promise.resolve(new Response("{}", { status: 401 })),
      Promise.resolve(new Response(JSON.stringify({ data: {} }), { status: 200 })),
      Promise.reject(new Error("unavailable")),
    ]) {
      const verifier = new ApiRealtimeTicketVerifier(OPTIONS, () => response);
      await expect(verifier.consume("opaque-ticket")).rejects.toMatchObject({
        code: "TRADER_REALTIME_TICKET_FAILED",
      });
    }
  });
});
