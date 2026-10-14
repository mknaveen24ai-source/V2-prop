import { Logger } from "@nestjs/common";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RealtimeRevocationService } from "./realtime-revocation.service.js";

Object.assign(process.env, {
  APP_ENV: "test",
  NODE_ENV: "test",
  DATABASE_URL: "postgresql://test:test@127.0.0.1:5433/test",
  REDIS_URL: "redis://127.0.0.1:6380",
  INTERNAL_SERVICE_AUTH_SECRET: Buffer.from(
    "phase1-internal-service-test-secret-at-least-32",
  ).toString("base64"),
  INTERNAL_REQUEST_TIMEOUT_MS: "250",
});

describe("API realtime revocation delivery", () => {
  afterEach(() => vi.restoreAllMocks());

  it("uses authenticated internal transport with the exact user/session target", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(JSON.stringify({ data: { revoked: true } }), { status: 200 }),
      );
    await new RealtimeRevocationService(request).revoke({ userId: "user", sessionId: "session" });
    const [url, options] = request.mock.calls[0]!;
    expect(url).toBe("http://127.0.0.1:4100/internal/v1/realtime/revoke");
    expect(options).toMatchObject({
      method: "POST",
      headers: {
        authorization: `Bearer ${Buffer.from("phase1-internal-service-test-secret-at-least-32").toString("base64")}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ userId: "user", sessionId: "session" }),
    });
    expect(options?.signal).toBeInstanceOf(AbortSignal);
    expect(options?.headers).not.toHaveProperty("origin");
  });

  it.each([
    () => Promise.reject(new Error("SECRET_REMOTE_DETAIL")),
    () => Promise.resolve(new Response("SECRET_REMOTE_DETAIL", { status: 503 })),
    () => Promise.resolve(new Response(JSON.stringify({ data: { revoked: false } }))),
  ])(
    "retains durable invalidation and emits only a bounded diagnostic on delivery failure",
    async (reply) => {
      const warning = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
      await expect(
        new RealtimeRevocationService(vi.fn(reply)).revoke({ userId: "user" }),
      ).resolves.toBeUndefined();
      expect(warning).toHaveBeenCalledExactlyOnceWith(
        "Realtime revocation delivery unavailable; session validation required",
      );
      expect(JSON.stringify(warning.mock.calls)).not.toContain("SECRET_REMOTE_DETAIL");
    },
  );

  it("aborts a stalled notification at the configured transport deadline", async () => {
    vi.useFakeTimers();
    const warning = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    const request = vi.fn<typeof fetch>().mockImplementation(
      (_url, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener("abort", () => reject(new Error("aborted")), {
            once: true,
          });
        }),
    );
    try {
      const delivery = new RealtimeRevocationService(request).revoke({ userId: "user" });
      await vi.advanceTimersByTimeAsync(250);
      await delivery;
      expect(request.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
      expect(warning).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
});
