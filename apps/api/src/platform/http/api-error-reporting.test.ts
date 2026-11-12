import type { ArgumentsHost } from "@nestjs/common";
import { HttpException, ServiceUnavailableException } from "@nestjs/common";
import { REDACTED } from "@propfirm/shared/observability";
import {
  initErrorReporting,
  resetErrorReportingForTests,
} from "@propfirm/shared/observability/node";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiErrorFilter } from "./api-error.filter.js";

// O-01: only unexpected (5xx) failures reach error tracking, tagged with the route template and
// request id (never the URL or body); client errors are not reported.
type Sdk = Awaited<ReturnType<NonNullable<Parameters<typeof initErrorReporting>[1]>>>;

function host(request: object): ArgumentsHost {
  const response = { status: () => response, json: () => undefined };
  return {
    switchToHttp: () => ({ getRequest: () => request, getResponse: () => response }),
  } as unknown as ArgumentsHost;
}

describe("ApiErrorFilter error reporting (O-01)", () => {
  const captureException = vi.fn();

  beforeEach(async () => {
    captureException.mockReset();
    const sdk = { init: vi.fn(), captureException, flush: vi.fn() } as unknown as Sdk;
    await initErrorReporting(
      {
        dsn: "https://0123456789abcdef@o1.ingest.sentry.io/2",
        release: "r",
        environment: "test",
        service: "api",
      },
      () => Promise.resolve(sdk),
    );
  });
  afterEach(() => resetErrorReportingForTests());

  it("reports an unexpected exception with the route template and request id only [O-03]", () => {
    const failure = new Error("connection reset for jane@example.com");
    new ApiErrorFilter().catch(
      failure,
      host({
        requestId: "req-1",
        url: "/api/v1/payouts/7d1c?token=abc",
        baseUrl: "",
        route: { path: "/api/v1/payouts/:id" },
      }),
    );
    expect(captureException).toHaveBeenCalledOnce();
    expect(captureException).toHaveBeenCalledWith(failure, {
      tags: { route: "/api/v1/payouts/:id", requestId: "req-1", status: "500" },
    });
  });

  it("does not report deliberate 5xx answers: readiness, Engine and dependency outages", () => {
    const filter = new ApiErrorFilter();
    filter.catch(
      new ServiceUnavailableException({ code: "SERVICE_NOT_READY", message: "not ready" }),
      host({ requestId: "req-3", route: { path: "/api/v1/health/ready" } }),
    );
    filter.catch(
      Object.assign(new Error("engine down"), { code: "ENGINE_UNAVAILABLE" }),
      host({ requestId: "req-4", route: { path: "/api/v1/orders" } }),
    );
    filter.catch(
      Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
      host({ requestId: "req-5", route: { path: "/api/v1/accounts" } }),
    );
    expect(captureException).not.toHaveBeenCalled();
  });

  it("reports a 5xx HttpException that carries no stable code", () => {
    const failure = new HttpException("upstream exploded", 502);
    new ApiErrorFilter().catch(failure, host({ requestId: "req-6", route: { path: "/api/v1/x" } }));
    expect(captureException).toHaveBeenCalledWith(failure, {
      tags: { route: "/api/v1/x", requestId: "req-6", status: "502" },
    });
  });

  it("does not report client errors", () => {
    new ApiErrorFilter().catch(
      new HttpException({ code: "VALIDATION_FAILED", message: "bad" }, 400),
      host({ requestId: "req-2", route: { path: "/api/v1/orders" } }),
    );
    expect(captureException).not.toHaveBeenCalled();
  });
});

// O-03: with no Sentry DSN an unexpected 5xx still leaves one local structured log line, with the
// request id, route template, method, error name and scrubbed stack, and never the request data.
describe("ApiErrorFilter local 5xx log (O-03)", () => {
  let lines: string[];

  beforeEach(() => {
    resetErrorReportingForTests();
    lines = [];
    vi.spyOn(console, "error").mockImplementation((line: unknown) => {
      lines.push(String(line));
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it("logs one structured line for an unexpected 5xx without any request data", () => {
    const failure = new TypeError("boom");
    new ApiErrorFilter().catch(
      failure,
      host({
        requestId: "req-9",
        method: "POST",
        url: "/api/v1/payouts/7d1c?token=query-secret",
        baseUrl: "",
        route: { path: "/api/v1/payouts/:id" },
        headers: { authorization: "Bearer header-secret" },
        body: { password: "body-secret" },
        query: { token: "query-secret" },
      }),
    );
    expect(lines).toHaveLength(1);
    const entry = JSON.parse(lines[0] ?? "") as Record<string, unknown>;
    expect(entry).toMatchObject({
      event: "api_unexpected_error",
      requestId: "req-9",
      method: "POST",
      route: "/api/v1/payouts/:id",
      status: 500,
      error: { name: "TypeError" },
    });
    expect((entry["error"] as { stack: string }).stack).toContain("boom");
    for (const secret of ["header-secret", "body-secret", "query-secret", "7d1c"]) {
      expect(lines[0]).not.toContain(secret);
    }
  });

  it("writes no line for client errors or deliberate 5xx answers", () => {
    const filter = new ApiErrorFilter();
    filter.catch(
      new HttpException({ code: "VALIDATION_FAILED", message: "bad" }, 400),
      host({ requestId: "req-a", route: { path: "/api/v1/orders" } }),
    );
    filter.catch(
      new ServiceUnavailableException({ code: "SERVICE_NOT_READY", message: "not ready" }),
      host({ requestId: "req-b", route: { path: "/api/v1/health/ready" } }),
    );
    expect(lines).toEqual([]);
  });

  it("scrubs secrets that appear in the error message or stack", () => {
    new ApiErrorFilter().catch(
      new Error(
        "connect failed postgres://app:pw-secret@db/prod for jane@example.com token=abcd1234secret",
      ),
      host({ requestId: "req-c", method: "GET", route: { path: "/api/v1/x" } }),
    );
    expect(lines).toHaveLength(1);
    for (const secret of ["pw-secret", "jane@example.com", "abcd1234secret"]) {
      expect(lines[0]).not.toContain(secret);
    }
    expect(lines[0]).toContain(REDACTED);
  });

  it("logs only the name for a non-Error throw", () => {
    new ApiErrorFilter().catch(
      "x",
      host({ requestId: "req-d", method: "GET", route: { path: "/api/v1/x" } }),
    );
    expect(lines).toHaveLength(1);
    expect((JSON.parse(lines[0] ?? "") as Record<string, unknown>)["error"]).toEqual({
      name: "NonErrorThrown",
    });
  });
});
