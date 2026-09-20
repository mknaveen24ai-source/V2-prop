import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSupportApiClient, readSupportCsrf, SupportApiError } from "../lib/api-client";

const envelope = (data: unknown, status = 200) =>
  new Response(JSON.stringify({ data, meta: { requestId: "req-1" } }), {
    status,
    headers: { "content-type": "application/json" },
  });
const failure = (status: number, code = "TEST_ERROR") =>
  new Response(
    JSON.stringify({ error: { code, message: "Server response" }, meta: { requestId: "req-2" } }),
    { status },
  );
const path = "/api/v1/support-agent/queues";

describe("support transport", () => {
  beforeEach(() => {
    document.cookie = "pf_support_csrf=csrf-123; path=/";
  });

  it("reads only the support CSRF cookie", () => {
    expect(readSupportCsrf("pf_csrf=wrong; pf_support_csrf=right%20value; pf_trader_csrf=no")).toBe(
      "right value",
    );
    expect(readSupportCsrf("pf_csrf=wrong")).toBeUndefined();
  });

  it("uses cookies and support CSRF for a state-changing request", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(envelope({ ok: true }));
    const client = createSupportApiClient({
      fetchImplementation: fetcher,
      readCookies: () => "pf_support_csrf=csrf-123",
    });
    await client.request("/api/v1/support-agent/tickets/search", {
      method: "POST",
      json: { query: "TK-1", limit: 50 },
      authenticated: true,
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe("/api/v1/support-agent/tickets/search");
    expect(init?.credentials).toBe("include");
    expect(new Headers(init?.headers).get("x-csrf-token")).toBe("csrf-123");
    expect(init?.body).toBe(JSON.stringify({ query: "TK-1", limit: 50 }));
  });

  it("does not require CSRF on login", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(envelope({ authenticated: true }));
    await createSupportApiClient({
      fetchImplementation: fetcher,
      readCookies: () => "pf_support_csrf=csrf-123",
    }).request("/api/v1/support-agent/auth/login", {
      method: "POST",
      json: { email: "a@b.test", password: "pw" },
      csrf: false,
    });
    expect(new Headers(fetcher.mock.calls[0]![1]?.headers).has("x-csrf-token")).toBe(false);
  });

  it("refreshes once and retries the original 401 once", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(failure(401))
      .mockResolvedValueOnce(envelope({ refreshed: true }))
      .mockResolvedValueOnce(envelope([{ queue: "MY", count: 1 }]));
    const client = createSupportApiClient({
      fetchImplementation: fetcher,
      readCookies: () => "pf_support_csrf=csrf-123",
    });
    expect(await client.request(path, { authenticated: true })).toEqual([
      { queue: "MY", count: 1 },
    ]);
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      path,
      "/api/v1/support-agent/auth/refresh",
      path,
    ]);
    expect(new Headers(fetcher.mock.calls[1]![1]?.headers).get("x-csrf-token")).toBe("csrf-123");
  });

  it("shares one refresh for concurrent 401 responses", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation((url) =>
        Promise.resolve(
          typeof url === "string" && url.endsWith("/refresh")
            ? envelope({ refreshed: true })
            : fetcher.mock.calls.filter(([path]) => path === url).length <= 2
              ? failure(401)
              : envelope([]),
        ),
      );
    const client = createSupportApiClient({
      fetchImplementation: fetcher,
      readCookies: () => "pf_support_csrf=csrf-123",
    });
    await Promise.all([
      client.request(path, { authenticated: true }),
      client.request(path, { authenticated: true }),
    ]);
    expect(
      fetcher.mock.calls.filter(([url]) => url === "/api/v1/support-agent/auth/refresh"),
    ).toHaveLength(1);
  });

  it("ends the support session after definitive refresh failure", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(failure(401))
      .mockResolvedValueOnce(failure(401));
    const event = vi.fn();
    window.addEventListener("support:session-ended", event);
    const client = createSupportApiClient({
      fetchImplementation: fetcher,
      readCookies: () => "pf_support_csrf=csrf-123",
    });
    await expect(client.request(path, { authenticated: true })).rejects.toBeInstanceOf(
      SupportApiError,
    );
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(event).toHaveBeenCalledTimes(1);
    window.removeEventListener("support:session-ended", event);
  });

  it("does not refresh or sign out on 403", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(failure(403));
    const event = vi.fn();
    window.addEventListener("support:session-ended", event);
    const client = createSupportApiClient({ fetchImplementation: fetcher });
    await expect(client.request(path, { authenticated: true })).rejects.toMatchObject({
      status: 403,
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(event).not.toHaveBeenCalled();
    window.removeEventListener("support:session-ended", event);
  });

  it("never replays a mutation after a transport failure or a second 401", async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("offline"));
    const client = createSupportApiClient({ fetchImplementation: fetcher });
    await expect(
      client.request("/api/v1/support-agent/tickets/a/claim", {
        method: "POST",
        json: {},
        authenticated: true,
      }),
    ).rejects.toMatchObject({ status: 0 });
    expect(fetcher).toHaveBeenCalledTimes(1);
    fetcher
      .mockReset()
      .mockResolvedValueOnce(failure(401))
      .mockResolvedValueOnce(envelope({ refreshed: true }))
      .mockResolvedValueOnce(failure(401));
    await expect(client.request(path, { authenticated: true })).rejects.toMatchObject({
      status: 401,
    });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("never uses browser storage for auth and rejects non-support paths", async () => {
    const get = vi.spyOn(Storage.prototype, "getItem");
    const set = vi.spyOn(Storage.prototype, "setItem");
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(envelope([]));
    const client = createSupportApiClient({ fetchImplementation: fetcher });
    await client.request(path, { authenticated: true });
    expect(get).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
    await expect(client.request("/api/v1/admin/users", { authenticated: true })).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(1);
    get.mockRestore();
    set.mockRestore();
  });
});
