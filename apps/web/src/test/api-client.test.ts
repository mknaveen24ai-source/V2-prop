import {
  ApiClientError,
  createApiClient,
  getPublicApiBaseUrl,
  normalizeApiError,
} from "../lib/api-client";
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
  it("normalizes an explicit public API base and its trailing slashes", () => {
    expect(getPublicApiBaseUrl("https://api.example.test///")).toBe("https://api.example.test");
  });

  it("falls back to same-origin when the build-time API base is missing", () => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "");

    expect(getPublicApiBaseUrl()).toBe("");
  });

  it("uses root-relative same-origin requests when the public API base is absent", async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    fetchSpy.mockResolvedValue(jsonResponse({ data: { authenticated: true } }, { status: 200 }));
    const client = createApiClient({
      baseUrl: getPublicApiBaseUrl(""),
      fetchImplementation: fetchSpy,
      readCookies: () => "pf_csrf=same-origin-proof",
    });

    await client.request("/api/v1/auth/login", {
      method: "POST",
      json: { email: "trader@example.test", password: "valid-shaped-password" },
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      "/api/v1/auth/login",
      expect.objectContaining({
        credentials: "include",
        method: "POST",
        body: JSON.stringify({
          email: "trader@example.test",
          password: "valid-shaped-password",
        }),
      }),
    );
    const request = fetchSpy.mock.calls[0]?.[1];
    expect(new Headers(request?.headers).get("x-csrf-token")).toBe("same-origin-proof");
  });

  it("rejects non-HTTP public API schemes", () => {
    expect(() => getPublicApiBaseUrl("javascript:alert(1)")).toThrow(
      "NEXT_PUBLIC_API_URL must use HTTP or HTTPS",
    );
  });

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

  describe("in-flight GET de-duplication", () => {
    function deferredFetch() {
      const resolvers: Array<(response: Response) => void> = [];
      const rejecters: Array<(error: unknown) => void> = [];
      const fetchSpy = vi.fn<typeof fetch>(
        () =>
          new Promise<Response>((resolve, reject) => {
            resolvers.push(resolve);
            rejecters.push(reject);
          }),
      );
      return { fetchSpy, resolvers, rejecters };
    }
    const make = (fetchImplementation: typeof fetch) =>
      createApiClient({ baseUrl: "", fetchImplementation, readCookies: () => "" });

    it("sends one network call for two simultaneous identical GETs, even from two client instances", async () => {
      const { fetchSpy, resolvers } = deferredFetch();
      const first = make(fetchSpy).request<{ data: number }>("/api/v1/me?x=1");
      const second = make(fetchSpy).request<{ data: number }>("/api/v1/me?x=1");
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      resolvers[0]?.(jsonResponse({ data: 7 }));
      await expect(first).resolves.toEqual({ data: 7 });
      await expect(second).resolves.toEqual({ data: 7 });
    });

    it("shares one call between separate clients that use the default window.fetch", async () => {
      const { fetchSpy, resolvers } = deferredFetch();
      const windowFetch = vi.spyOn(window, "fetch").mockImplementation(fetchSpy);
      try {
        const first = createApiClient({ baseUrl: "", readCookies: () => "" });
        const second = createApiClient({ baseUrl: "", readCookies: () => "" });
        const a = first.request("/api/v1/default-fetch");
        const b = second.request("/api/v1/default-fetch");
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        resolvers[0]?.(jsonResponse({ data: 1 }));
        await Promise.all([a, b]);
      } finally {
        windowFetch.mockRestore();
      }
    });

    it("does not share GETs that differ in query or headers", () => {
      const { fetchSpy } = deferredFetch();
      const client = make(fetchSpy);
      void client.request("/api/v1/me?x=1");
      void client.request("/api/v1/me?x=2");
      void client.request("/api/v1/me?x=1", { headers: { "x-account-id": "a" } });
      expect(fetchSpy).toHaveBeenCalledTimes(3);
    });

    it("sends a new call for a GET made after the first one settled (no cache)", async () => {
      const fetchSpy = vi.fn<typeof fetch>();
      fetchSpy
        .mockResolvedValueOnce(jsonResponse({ data: 1 }))
        .mockResolvedValueOnce(jsonResponse({ data: 2 }));
      const client = make(fetchSpy);
      await expect(client.request("/api/v1/me")).resolves.toEqual({ data: 1 });
      await expect(client.request("/api/v1/me")).resolves.toEqual({ data: 2 });
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    it("does not remember a failed GET", async () => {
      const fetchSpy = vi.fn<typeof fetch>();
      fetchSpy
        .mockResolvedValueOnce(jsonResponse({ error: { code: "BOOM" } }, { status: 500 }))
        .mockResolvedValueOnce(jsonResponse({ data: 2 }));
      const client = make(fetchSpy);
      await expect(client.request("/api/v1/me")).rejects.toBeInstanceOf(ApiClientError);
      await expect(client.request("/api/v1/me")).resolves.toEqual({ data: 2 });
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    it("removes the entry when the request settles, even if the end-of-turn cleanup never runs", async () => {
      const original = globalThis.queueMicrotask.bind(globalThis);
      let suppress = false;
      globalThis.queueMicrotask = (callback) => {
        if (!suppress) original(callback);
      };
      try {
        const { fetchSpy, resolvers } = deferredFetch();
        const client = make(fetchSpy);
        suppress = true;
        const first = client.request("/api/v1/settle");
        suppress = false;
        resolvers[0]?.(jsonResponse({ data: 1 }));
        await first;
        void client.request("/api/v1/settle");
        expect(fetchSpy).toHaveBeenCalledTimes(2);
      } finally {
        suppress = false;
        globalThis.queueMicrotask = original;
      }
    });

    it("returns a rejected promise, not a synchronous throw, for an unusable header", async () => {
      const { fetchSpy } = deferredFetch();
      const client = make(fetchSpy);
      let result: Promise<unknown> | undefined;
      expect(() => {
        result = client.request("/api/v1/me", { headers: { "bad header": "x" } });
      }).not.toThrow();
      await expect(result).rejects.toBeInstanceOf(Error);
    });

    it("never shares POST requests", () => {
      const { fetchSpy } = deferredFetch();
      const client = make(fetchSpy);
      void client.request("/api/v1/x", { method: "POST", json: { a: 1 } });
      void client.request("/api/v1/x", { method: "POST", json: { a: 1 } });
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    it("never shares a request that carries an abort signal, so one abort cannot fail another", async () => {
      const { fetchSpy, resolvers } = deferredFetch();
      const client = make(fetchSpy);
      const controller = new AbortController();
      const withSignal = client.request("/api/v1/me", { signal: controller.signal });
      const without = client.request<{ data: number }>("/api/v1/me");
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(fetchSpy.mock.calls[0]?.[1]?.signal).toBe(controller.signal);
      controller.abort();
      resolvers[1]?.(jsonResponse({ data: 9 }));
      await expect(without).resolves.toEqual({ data: 9 });
      resolvers[0]?.(jsonResponse({ data: 1 }));
      await withSignal;
    });

    it("does not let a GET sent in a later turn join one that is still in flight", async () => {
      const { fetchSpy } = deferredFetch();
      const client = make(fetchSpy);
      void client.request("/api/v1/me");
      await Promise.resolve();
      void client.request("/api/v1/me");
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    it("does not let a GET sent after a mutation join an earlier GET", () => {
      const { fetchSpy } = deferredFetch();
      const client = make(fetchSpy);
      void client.request("/api/v1/orders");
      void client.request("/api/v1/orders", { method: "POST", json: {} });
      void client.request("/api/v1/orders");
      expect(fetchSpy).toHaveBeenCalledTimes(3);
    });
  });
});
