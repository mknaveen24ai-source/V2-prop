import { ApiClientError, createApiClient, normalizeApiError } from "../lib/api-client";
import { describe, expect, it, vi } from "vitest";

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("content-type", "application/json");
  return new Response(JSON.stringify(body), {
    ...init,
    headers,
  });
}

describe("browser API client", () => {
  it("includes credentials and omits CSRF for GET requests", async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    fetchSpy.mockResolvedValue(jsonResponse({ data: { ready: true } }, { status: 200 }));
    const client = createApiClient({
      baseUrl: "https://api.example.test/",
      fetchImplementation: fetchSpy,
      readCookies: () => "pf_csrf=csrf-value; pf_trader_access=unreadable-by-contract",
    });

    await expect(client.request<{ data: { ready: boolean } }>("/health")).resolves.toEqual({
      data: { ready: true },
    });

    const request = fetchSpy.mock.calls[0]?.[1];
    expect(fetchSpy).toHaveBeenCalledWith(
      "https://api.example.test/health",
      expect.objectContaining({ credentials: "include", method: "GET" }),
    );
    expect(new Headers(request?.headers).has("x-csrf-token")).toBe(false);
  });

  it.each(["POST", "PATCH", "DELETE"] as const)(
    "copies the trader CSRF cookie into the header for %s",
    async (method) => {
      const fetchSpy = vi.fn<typeof fetch>();
      fetchSpy.mockResolvedValue(new Response(null, { status: 204 }));
      const client = createApiClient({
        baseUrl: "https://api.example.test",
        fetchImplementation: fetchSpy,
        readCookies: () => "pf_csrf=proof%2Bvalue; pf_trader_access=not-inspected",
      });

      await client.request("/resource", { method, json: { action: "preview" } });

      const request = fetchSpy.mock.calls[0]?.[1];
      const headers = new Headers(request?.headers);
      expect(request?.credentials).toBe("include");
      expect(headers.get("x-csrf-token")).toBe("proof+value");
      expect(headers.get("content-type")).toBe("application/json");
      expect(request?.body).toBe(JSON.stringify({ action: "preview" }));
    },
  );

  it("normalizes the public API error envelope and keeps only safe validation fields", async () => {
    const response = jsonResponse(
      {
        error: {
          code: "VALIDATION_FAILED",
          message: "Request validation failed",
          details: [
            { path: "email", code: "invalid_string", rawValue: "private@example.test" },
            { path: 42, code: "ignored" },
          ],
        },
        internal: { stack: "must-not-leak" },
      },
      { status: 400 },
    );

    await expect(normalizeApiError(response)).resolves.toEqual({
      status: 400,
      code: "VALIDATION_FAILED",
      message: "Request validation failed",
      validation: [{ path: "email", code: "invalid_string" }],
    });
  });

  it("returns a safe fallback for malformed server errors", async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    fetchSpy.mockResolvedValue(
      jsonResponse(
        { error: { code: "invalid code", message: { raw: "secret" } }, stack: "hidden" },
        { status: 503 },
      ),
    );
    const client = createApiClient({
      baseUrl: "https://api.example.test",
      fetchImplementation: fetchSpy,
    });

    const error = await client.request("/status").catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ApiClientError);
    expect(error).toMatchObject({
      status: 503,
      code: undefined,
      message: "The service is temporarily unavailable.",
      validation: undefined,
    });
    expect(error).not.toHaveProperty("stack", "hidden");
  });
});
