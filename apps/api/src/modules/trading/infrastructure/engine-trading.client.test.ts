import { describe, expect, it, vi } from "vitest";
import { EngineTradingClient } from "./engine-trading.client.js";

Object.assign(process.env, {
  APP_ENV: "test",
  NODE_ENV: "test",
  DATABASE_URL: "postgresql://test:test@127.0.0.1:5433/test",
  REDIS_URL: "redis://127.0.0.1:6380",
});

describe("EngineTradingClient", () => {
  it("sends trading commands through the authenticated internal body-only transport", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ data: { id: "order-1", status: "ACCEPTED" } }), {
        status: 202,
        headers: { "content-type": "application/json" },
      }),
    );
    const client = new EngineTradingClient(request);
    const input = {
      userId: "user-1",
      accountId: "account-1",
      clientCommandId: "retry-key",
      orderType: "MARKET" as const,
      side: "BUY" as const,
      symbol: "EURUSD",
      requestedVolume: "1.00000000",
    };

    await expect(client.place(input)).resolves.toEqual({ id: "order-1", status: "ACCEPTED" });
    const [url, init] = request.mock.calls[0]!;
    expect(url).toBe("http://127.0.0.1:4100/internal/v1/trading/orders");
    if (typeof url !== "string") throw new Error("Expected a string URL");
    expect(init?.method).toBe("POST");
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toMatch(/^Bearer /);
    expect(headers.get("content-type")).toBe("application/json");
    expect(init?.body).toBe(JSON.stringify(input));
    expect(url).not.toContain("retry-key");
  });

  it("preserves only allowlisted Engine error codes and fails closed otherwise", async () => {
    const conflict = new EngineTradingClient(
      vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: { code: "IDEMPOTENCY_KEY_CONFLICT", message: "internal detail" },
          }),
          { status: 409 },
        ),
      ),
    );
    await expect(
      conflict.place({
        userId: "user-1",
        accountId: "account-1",
        clientCommandId: "retry-key",
        orderType: "MARKET",
        side: "BUY",
        symbol: "EURUSD",
        requestedVolume: "1",
      }),
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_CONFLICT" });

    const unknown = new EngineTradingClient(
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          new Response(JSON.stringify({ error: { code: "SQL_PASSWORD_LEAK" } }), { status: 500 }),
        ),
    );
    await expect(
      unknown.snapshot({ userId: "user-1", accountId: "account-1" }),
    ).rejects.toMatchObject({ code: "ENGINE_UNAVAILABLE" });
  });
});
