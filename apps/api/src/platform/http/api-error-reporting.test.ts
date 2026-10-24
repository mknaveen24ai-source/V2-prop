import type { ArgumentsHost } from "@nestjs/common";
import { HttpException } from "@nestjs/common";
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

  it("reports an unexpected exception with the route template and request id only", () => {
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

  it("does not report client errors", () => {
    new ApiErrorFilter().catch(
      new HttpException({ code: "VALIDATION_FAILED", message: "bad" }, 400),
      host({ requestId: "req-2", route: { path: "/api/v1/orders" } }),
    );
    expect(captureException).not.toHaveBeenCalled();
  });
});
