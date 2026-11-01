import { describe, expect, it, vi } from "vitest";
import { ApiRealtimeTicketVerifier } from "./api-realtime-ticket-verifier.js";

const IDENTITY = {
  userId: "user-1",
  sessionId: "session-1",
  tokenVersion: "1",
  sessionExpiresAt: new Date(Date.now() + 60000).toISOString(),
};
const OPTIONS = Object.freeze({
  apiBaseUrl: "http://api.internal/api/v1",
  authSecret: "internal-secret",
  requestTimeoutMilliseconds: 100,
});

describe("ApiRealtimeTicketVerifier", () => {
  it("sends the opaque ticket only in an authenticated internal POST body", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ data: IDENTITY }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const verifier = new ApiRealtimeTicketVerifier(OPTIONS, request);

    await expect(verifier.consume("opaque-ticket")).resolves.toEqual(IDENTITY);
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
  it("uses an authenticated bounded internal request for fallback session validation", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify({ data: IDENTITY })));
    await expect(
      new ApiRealtimeTicketVerifier(OPTIONS, request).validate(IDENTITY),
    ).resolves.toEqual(IDENTITY);
    expect(request.mock.calls[0]?.[0]).toBe(
      "http://api.internal/api/v1/internal/realtime/tickets/validate",
    );
    expect(request.mock.calls[0]?.[1]?.headers).toMatchObject({
      authorization: "Bearer internal-secret",
    });
  });

  it("[R-08] posts exactly {userId, sessionId, tokenVersion} on validate, whatever object it is given", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify({ data: IDENTITY })));
    // The caller may hand over the full authenticated identity (expiry + account scope);
    // the API route is strict, so none of the extra fields may reach the wire.
    const wide = { ...IDENTITY, accountIds: ["account-1"], extra: true };
    await new ApiRealtimeTicketVerifier(OPTIONS, request).validate(wide);

    const raw = request.mock.calls[0]?.[1]?.body;
    if (typeof raw !== "string") throw new Error("Expected a JSON string request body");
    const body: unknown = JSON.parse(raw);
    expect(Object.keys(body as object).sort()).toEqual(["sessionId", "tokenVersion", "userId"]);
    expect(body).toStrictEqual({
      userId: IDENTITY.userId,
      sessionId: IDENTITY.sessionId,
      tokenVersion: IDENTITY.tokenVersion,
    });
    expect(JSON.stringify(body)).not.toContain("account-1");
  });

  it("[R-08] validate fails closed on 400, 401, 503 and transport errors", async () => {
    for (const response of [
      Promise.resolve(new Response("{}", { status: 400 })),
      Promise.resolve(new Response("{}", { status: 401 })),
      Promise.resolve(new Response("{}", { status: 503 })),
      Promise.reject(new Error("unavailable")),
    ]) {
      await expect(
        new ApiRealtimeTicketVerifier(OPTIONS, () => response).validate(IDENTITY),
      ).rejects.toMatchObject({ code: "TRADER_REALTIME_TICKET_FAILED" });
    }
  });

  it("rejects missing session authority and already expired authoritative sessions", async () => {
    for (const data of [
      { userId: "user-1" },
      { ...IDENTITY, sessionExpiresAt: new Date(0).toISOString() },
    ]) {
      const request = vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response(JSON.stringify({ data })));
      await expect(
        new ApiRealtimeTicketVerifier(OPTIONS, request).consume("ticket"),
      ).rejects.toMatchObject({ code: "TRADER_REALTIME_TICKET_FAILED" });
    }
  });
});
