import { describe, expect, it, vi } from "vitest";
import {
  createAdminApiClient,
  AdminApiError,
  normalizeBaseUrl,
  readCsrfCookie,
} from "../lib/api-client";
import { paymentDetail as loadPaymentDetail, paymentReviews } from "../lib/admin-api";
import { fail, installFetch, ok, payment, paymentDetail } from "./fixtures";

const protectedPath = "/api/v1/admin/auth/sessions";
const paymentAction = `/api/v1/admin/payments/${payment.paymentId}/approve`;

function failedResponse(status: number): Response {
  return fail(status, "TEST_ERROR", `HTTP ${status}`);
}

function malformedResponse(): Response {
  return new Response("invalid JSON", { status: 200 });
}
function requestUrl(input: RequestInfo | URL): string {
  return input instanceof Request ? input.url : input instanceof URL ? input.href : input;
}

describe("admin API client", () => {
  it("validates the configured origin and admin-only paths", async () => {
    expect(normalizeBaseUrl("https://api.example.test/")).toBe("https://api.example.test");
    expect(() => normalizeBaseUrl("https://api.example.test/path")).toThrow();
    const client = createAdminApiClient({ baseUrl: "" });
    await expect(client.request("/api/v1/trader/me")).rejects.toThrow("admin paths");
  });

  it("rejects raw, encoded, and nested path traversal before fetch", async () => {
    const sent: string[] = [];
    const fetcher = vi.fn((input: RequestInfo | URL) => {
      sent.push(requestUrl(input));
      return Promise.resolve(ok({}));
    });
    const client = createAdminApiClient({
      baseUrl: "https://api.example.test",
      fetchImplementation: fetcher,
    });
    for (const path of [
      "/api/v1/admin/../trading/orders",
      "/api/v1/admin/%2e%2e/trading/orders",
      "/api/v1/admin/%2E%2E/trading/orders",
      "/api/v1/admin/foo/../../trading/orders",
      "/api/v1/admin/users/../../trading/orders",
      "/api/v1/admin/users/%2e./%2e%2e/trading/orders",
      "/api/v1/admin/%252e%252e/trading/orders",
    ]) {
      await expect(client.request(path)).rejects.toThrow("admin paths");
    }
    expect(fetcher).not.toHaveBeenCalled();
    for (const path of [
      "/api/v1/admin/auth/sessions",
      "/api/v1/admin/users?limit=50",
      "/api/v1/admin/payments/reviews?limit=50&offset=0",
    ]) {
      await expect(client.request(path)).resolves.toEqual({});
    }
    expect(sent).toEqual([
      "https://api.example.test/api/v1/admin/auth/sessions",
      "https://api.example.test/api/v1/admin/users?limit=50",
      "https://api.example.test/api/v1/admin/payments/reviews?limit=50&offset=0",
    ]);
  });

  it("reads only the admin CSRF cookie and sends credentials", async () => {
    const sent: { input: RequestInfo | URL; init: RequestInit | undefined }[] = [];
    const fetcher = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      sent.push({ input, init });
      return Promise.resolve(ok({ searched: true }));
    });
    const client = createAdminApiClient({
      baseUrl: "https://api.example.test",
      fetchImplementation: fetcher,
      readCookies: () => "pf_admin_access=secret; pf_csrf=csrf%20value; pf_support_csrf=wrong",
    });
    await client.request("/api/v1/admin/users/search", { method: "POST", json: { query: "ava" } });
    expect(readCsrfCookie("pf_support_csrf=wrong; pf_csrf=csrf%20value")).toBe("csrf value");
    const init = sent[0]?.init;
    expect(init?.credentials).toBe("include");
    expect((init?.headers as Headers).get("x-csrf-token")).toBe("csrf value");
    expect(sent[0]?.input).toBe("https://api.example.test/api/v1/admin/users/search");
  });

  it("refreshes at most once after a protected 401 and retries once", async () => {
    const paths: string[] = [];
    const fetcher = vi.fn((input: RequestInfo | URL) => {
      const path = input instanceof Request ? input.url : input instanceof URL ? input.href : input;
      paths.push(path);
      if (path.endsWith("/auth/refresh")) return Promise.resolve(ok({ refreshed: true }));
      return Promise.resolve(
        paths.filter((item) => item.endsWith("/auth/sessions")).length === 1
          ? fail(401, "AUTHENTICATION_REQUIRED", "Session expired")
          : ok([]),
      );
    });
    const client = createAdminApiClient({
      fetchImplementation: fetcher,
      readCookies: () => "pf_csrf=test",
    });
    await expect(
      client.request("/api/v1/admin/auth/sessions", { authenticated: true }),
    ).resolves.toEqual([]);
    expect(paths).toEqual([
      "/api/v1/admin/auth/sessions",
      "/api/v1/admin/auth/refresh",
      "/api/v1/admin/auth/sessions",
    ]);
  });

  it.each([protectedPath, paymentAction])(
    "retries a protected 401 once for %s, including a payment POST",
    async (path) => {
      const ended = vi.fn();
      window.addEventListener("admin:session-ended", ended);
      try {
        const seen: string[] = [];
        const fetcher = vi.fn((input: RequestInfo | URL) => {
          const url = requestUrl(input);
          seen.push(url);
          if (url.endsWith("/auth/refresh")) return Promise.resolve(ok({ refreshed: true }));
          return Promise.resolve(
            seen.filter((item) => item === path).length === 1
              ? failedResponse(401)
              : ok({ accepted: true }),
          );
        });
        const client = createAdminApiClient({ fetchImplementation: fetcher });
        await expect(
          client.request(path, {
            method: path === paymentAction ? "POST" : "GET",
            ...(path === paymentAction ? { json: { reason: "reviewed" } } : {}),
            authenticated: true,
          }),
        ).resolves.toEqual({ accepted: true });
        expect(seen).toEqual([path, "/api/v1/admin/auth/refresh", path]);
        expect(ended).not.toHaveBeenCalled();
      } finally {
        window.removeEventListener("admin:session-ended", ended);
      }
    },
  );

  it("does not refresh or end the session for an original non-401 response", async () => {
    const ended = vi.fn();
    window.addEventListener("admin:session-ended", ended);
    try {
      const fetcher = vi.fn(() => Promise.resolve(failedResponse(409)));
      const client = createAdminApiClient({ fetchImplementation: fetcher });
      await expect(
        client.request(paymentAction, { method: "POST", authenticated: true }),
      ).rejects.toMatchObject({
        status: 409,
      });
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(ended).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("admin:session-ended", ended);
    }
  });

  it.each([400, 403, 408, 409, 429, 503])(
    "does not end the session when refresh returns HTTP %i",
    async (status) => {
      const ended = vi.fn();
      window.addEventListener("admin:session-ended", ended);
      try {
        let calls = 0;
        const fetcher = vi.fn(() =>
          Promise.resolve(++calls === 1 ? failedResponse(401) : failedResponse(status)),
        );
        const client = createAdminApiClient({ fetchImplementation: fetcher });
        await expect(client.request(protectedPath, { authenticated: true })).rejects.toMatchObject({
          status,
        });
        expect(fetcher).toHaveBeenCalledTimes(2);
        expect(ended).not.toHaveBeenCalled();
      } finally {
        window.removeEventListener("admin:session-ended", ended);
      }
    },
  );

  it.each([400, 403, 408, 409, 429, 503])(
    "does not end the session when the one-time retry returns HTTP %i",
    async (status) => {
      const ended = vi.fn();
      window.addEventListener("admin:session-ended", ended);
      try {
        let calls = 0;
        const fetcher = vi.fn((input: RequestInfo | URL) => {
          calls += 1;
          if (calls === 1) return Promise.resolve(failedResponse(401));
          if (requestUrl(input).endsWith("/auth/refresh"))
            return Promise.resolve(ok({ refreshed: true }));
          return Promise.resolve(failedResponse(status));
        });
        const client = createAdminApiClient({ fetchImplementation: fetcher });
        await expect(client.request(protectedPath, { authenticated: true })).rejects.toMatchObject({
          status,
        });
        expect(fetcher).toHaveBeenCalledTimes(3);
        expect(ended).not.toHaveBeenCalled();
      } finally {
        window.removeEventListener("admin:session-ended", ended);
      }
    },
  );

  it.each(["refresh", "retry"])(
    "does not end the session for %s network or invalid-response failures",
    async (phase) => {
      for (const failure of ["network", "invalid"] as const) {
        const ended = vi.fn();
        window.addEventListener("admin:session-ended", ended);
        try {
          let calls = 0;
          const fetcher = vi.fn((input: RequestInfo | URL): Promise<Response> => {
            calls += 1;
            if (calls === 1) return Promise.resolve(failedResponse(401));
            if (phase !== (requestUrl(input).endsWith("/auth/refresh") ? "refresh" : "retry"))
              return Promise.resolve(ok({ refreshed: true }));
            if (failure === "network") return Promise.reject(new TypeError("offline"));
            return Promise.resolve(malformedResponse());
          });
          const client = createAdminApiClient({ fetchImplementation: fetcher });
          await expect(
            client.request(protectedPath, { authenticated: true }),
          ).rejects.toMatchObject({
            code: failure === "network" ? "NETWORK_ERROR" : "INVALID_RESPONSE",
          });
          expect(fetcher).toHaveBeenCalledTimes(phase === "refresh" ? 2 : 3);
          expect(ended).not.toHaveBeenCalled();
        } finally {
          window.removeEventListener("admin:session-ended", ended);
        }
      }
    },
  );

  it("ends the session exactly once when the retried request is HTTP 401", async () => {
    const ended = vi.fn();
    window.addEventListener("admin:session-ended", ended);
    try {
      const fetcher = vi.fn((input: RequestInfo | URL) =>
        Promise.resolve(
          requestUrl(input).endsWith("/auth/refresh")
            ? ok({ refreshed: true })
            : failedResponse(401),
        ),
      );
      const client = createAdminApiClient({ fetchImplementation: fetcher });
      await expect(client.request(protectedPath, { authenticated: true })).rejects.toMatchObject({
        status: 401,
      });
      expect(fetcher).toHaveBeenCalledTimes(3);
      expect(ended).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener("admin:session-ended", ended);
    }
  });

  it("redirect signal follows a failed refresh without loops", async () => {
    const ended = vi.fn();
    window.addEventListener("admin:session-ended", ended);
    const fetcher = vi.fn(() =>
      Promise.resolve(fail(401, "AUTHENTICATION_REQUIRED", "Session expired")),
    );
    const client = createAdminApiClient({ fetchImplementation: fetcher });
    await expect(
      client.request("/api/v1/admin/auth/sessions", { authenticated: true }),
    ).rejects.toBeInstanceOf(AdminApiError);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(ended).toHaveBeenCalledTimes(1);
    window.removeEventListener("admin:session-ended", ended);
  });

  it("does not retry an uncertain financial mutation", async () => {
    const fetcher = vi.fn((): Promise<Response> => Promise.reject(new TypeError("Network failed")));
    const client = createAdminApiClient({ fetchImplementation: fetcher });
    await expect(
      client.request("/api/v1/admin/payments/123/approve", {
        method: "POST",
        json: { reason: "reviewed" },
        authenticated: true,
      }),
    ).rejects.toMatchObject({ status: 0, code: "NETWORK_ERROR" });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("rejects malformed success envelopes", async () => {
    const fetcher = vi.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify({ data: [] }), {
          headers: { "content-type": "application/json" },
        }),
      ),
    );
    const client = createAdminApiClient({ fetchImplementation: fetcher });
    await expect(client.request("/api/v1/admin/auth/sessions")).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
    });
  });
});

describe("payment decimal payloads", () => {
  const malformed = ["NaN", "", "Infinity", "1e9", "abc"];

  it.each(malformed)("rejects malformed summary quantities: %s", async (value) => {
    for (const field of ["expectedAssetQuantity", "receivedAssetQuantity"] as const) {
      installFetch(() =>
        ok({
          items: [{ ...payment, [field]: value }],
          pagination: { limit: 50, offset: 0, hasMore: false },
        }),
      );
      await expect(paymentReviews()).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
    }
  });

  it.each(malformed)("rejects malformed detail and order amounts: %s", async (value) => {
    for (const data of [
      { ...paymentDetail, expectedUsdAmount: value },
      { ...paymentDetail, expectedAssetQuantity: value },
      { ...paymentDetail, receivedAssetQuantity: value },
      { ...paymentDetail, orders: [{ ...paymentDetail.orders[0], finalAmount: value }] },
    ]) {
      installFetch(() => ok(data));
      await expect(loadPaymentDetail(payment.paymentId)).rejects.toMatchObject({
        code: "INVALID_RESPONSE",
      });
    }
  });

  it.each(malformed)("rejects malformed decision quantities: %s", async (value) => {
    for (const field of ["expectedAssetQuantity", "receivedAssetQuantity"] as const) {
      installFetch(() =>
        ok({
          ...paymentDetail,
          decision: {
            decision: "APPROVED",
            adminId: "admin-1",
            reason: "reviewed",
            expectedAssetQuantity: "0",
            receivedAssetQuantity: "0",
            [field]: value,
            asset: "BTC",
            network: "BTC",
            createdAt: "2026-09-19T12:00:00.000Z",
          },
        }),
      );
      await expect(loadPaymentDetail(payment.paymentId)).rejects.toMatchObject({
        code: "INVALID_RESPONSE",
      });
    }
  });

  it("preserves accepted decimals exactly across summary, detail, order, and decision", async () => {
    installFetch((url) =>
      url.pathname.endsWith("/payments/reviews")
        ? ok({
            items: [
              { ...payment, expectedAssetQuantity: "0.00", receivedAssetQuantity: "16.00000000" },
            ],
            pagination: { limit: 50, offset: 0, hasMore: false },
          })
        : ok({
            ...paymentDetail,
            expectedAssetQuantity: "0.00",
            receivedAssetQuantity: "16.00000000",
            expectedUsdAmount: "123.45678901",
            orders: [{ ...paymentDetail.orders[0], finalAmount: "0" }],
            decision: {
              decision: "APPROVED",
              adminId: "admin-1",
              reason: "reviewed",
              expectedAssetQuantity: "0",
              receivedAssetQuantity: "123.45678901",
              asset: "BTC",
              network: "BTC",
              createdAt: "2026-09-19T12:00:00.000Z",
            },
          }),
    );
    const page = await paymentReviews();
    const detail = await loadPaymentDetail(payment.paymentId);
    expect(page.items[0]).toMatchObject({
      expectedAssetQuantity: "0.00",
      receivedAssetQuantity: "16.00000000",
    });
    expect(detail).toMatchObject({
      expectedAssetQuantity: "0.00",
      receivedAssetQuantity: "16.00000000",
      expectedUsdAmount: "123.45678901",
      orders: [{ finalAmount: "0" }],
      decision: { expectedAssetQuantity: "0", receivedAssetQuantity: "123.45678901" },
    });
  });

  it("accepts null only for nullable payment quantities", async () => {
    installFetch((url) =>
      url.pathname.endsWith("/payments/reviews")
        ? ok({
            items: [{ ...payment, expectedAssetQuantity: null, receivedAssetQuantity: null }],
            pagination: { limit: 50, offset: 0, hasMore: false },
          })
        : ok({
            ...paymentDetail,
            expectedAssetQuantity: null,
            receivedAssetQuantity: null,
            decision: {
              decision: "APPROVED",
              adminId: "admin-1",
              reason: "reviewed",
              expectedAssetQuantity: null,
              receivedAssetQuantity: null,
              asset: "BTC",
              network: "BTC",
              createdAt: "2026-09-19T12:00:00.000Z",
            },
          }),
    );
    expect((await paymentReviews()).items[0]).toMatchObject({
      expectedAssetQuantity: null,
      receivedAssetQuantity: null,
    });
    expect(await loadPaymentDetail(payment.paymentId)).toMatchObject({
      expectedAssetQuantity: null,
      receivedAssetQuantity: null,
      decision: { expectedAssetQuantity: null, receivedAssetQuantity: null },
    });
  });
});
