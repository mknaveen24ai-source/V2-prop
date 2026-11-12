import type { ArgumentsHost } from "@nestjs/common";
import { HttpException, ServiceUnavailableException } from "@nestjs/common";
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
