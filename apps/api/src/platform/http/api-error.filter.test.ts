import "reflect-metadata";
import { Module, type ArgumentsHost, type INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("@propfirm/config/server", () => ({ loadApiConfig: () => ({}) }));
import { AdminAuthController } from "../../modules/auth/admin/admin-auth.controller.js";
import { AdminAuthError, AdminAuthService } from "../../modules/auth/admin/admin-auth.service.js";
import { SupportAuthController } from "../../modules/auth/support/support-auth.controller.js";
import {
  SupportAuthError,
  SupportAuthService,
} from "../../modules/auth/support/support-auth.service.js";
import { TraderAuthController } from "../../modules/auth/trader/trader-auth.controller.js";
import {
  TraderAuthError,
  TraderAuthService,
} from "../../modules/auth/trader/trader-auth.service.js";
import { ApiErrorFilter, PUBLIC_ROLLING_CODES, publicException } from "./api-error.filter.js";
import { attachRequestId, type RequestWithId, type ResponseWithHeader } from "./request-id.js";

function coded(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

describe("API error sanitization", () => {
  it.each([
    { surface: "Admin", AuthError: AdminAuthError },
    { surface: "Trader", AuthError: TraderAuthError },
    { surface: "Support", AuthError: SupportAuthError },
  ])("returns an unauthorized credential response for $surface login", ({ AuthError }) => {
    expect(
      publicException(new AuthError("INVALID_CREDENTIALS", "Invalid email or password")),
    ).toEqual({
      status: 401,
      code: "INVALID_CREDENTIALS",
      message: "Invalid email or password",
    });
  });

  it.each([
    "PAYOUT_DESTINATION_INVALID",
    "PAYOUT_NETWORK_UNSUPPORTED",
    "PAYOUT_DESTINATION_MISMATCH",
  ])("answers the payout destination input error %s with 400, not the PAYOUT_ 409", (code) => {
    expect(publicException(coded(code, "Payout wallet is invalid"))).toMatchObject({
      status: 400,
      code,
    });
  });

  it.each([
    [
      coded("PAYOUT_ACTIVE_EXISTS", "This account already has an active payout"),
      409,
      "PAYOUT_ACTIVE_EXISTS",
      "This account already has an active payout",
    ],
    [
      coded(
        "UNKNOWN_UPPERCASE_CODE",
        "postgresql://synthetic:fake-password@db.internal:5432/private?token=fake-token\n    at internal (/srv/private/auth.ts:1:1)",
      ),
      500,
      "INTERNAL_ERROR",
      "An unexpected error occurred",
    ],
    [
      coded("INVALID_INTERNAL_CREDENTIALS", "internal topology at db.internal:5432"),
      500,
      "INTERNAL_ERROR",
      "An unexpected error occurred",
    ],
    [
      coded("ECONNREFUSED", "connect ECONNREFUSED 127.0.0.1:5432"),
      503,
      "DEPENDENCY_UNAVAILABLE",
      "A required dependency is unavailable",
    ],
    [
      coded("ENOTFOUND", "getaddrinfo ENOTFOUND redis.internal"),
      503,
      "DEPENDENCY_UNAVAILABLE",
      "A required dependency is unavailable",
    ],
    [
      coded("ETIMEDOUT", "connect ETIMEDOUT 10.0.0.8:443"),
      504,
      "DEPENDENCY_TIMEOUT",
      "A required dependency timed out",
    ],
    [
      new Error("filesystem /srv/private/secrets.txt"),
      500,
      "INTERNAL_ERROR",
      "An unexpected error occurred",
    ],
  ] as const)("maps and sanitizes %#", (error, status, code, message) => {
    const result = publicException(error);
    expect(result).toEqual({ status, code, message });
    expect(JSON.stringify(result)).not.toMatch(
      /127\.0\.0\.1|5432|redis\.internal|10\.0\.0\.8|\/srv\/private|postgresql:|fake-password|fake-token|at internal/,
    );
  });

  it("DEV-3: exposes the rolling codes that have no public prefix, one by one, with stable statuses", () => {
    expect([...PUBLIC_ROLLING_CODES].sort()).toEqual([
      "AUTHORITY_GENERATION_MISMATCH",
      "LEGACY_BILLING_RETIRED",
      "LEGACY_PURCHASE_RETIRED",
      "ROLLING_BILLING_NOT_ENABLED",
      "STALE_PREVIEW",
    ]);
    expect(
      publicException(coded("AUTHORITY_GENERATION_MISMATCH", "not at the owner generation")),
    ).toMatchObject({ status: 503, code: "AUTHORITY_GENERATION_MISMATCH" });
    for (const code of [
      "LEGACY_BILLING_RETIRED",
      "LEGACY_PURCHASE_RETIRED",
      "ROLLING_BILLING_NOT_ENABLED",
      "STALE_PREVIEW",
    ])
      expect(publicException(coded(code, code))).toMatchObject({ status: 409, code });
    // An allowlist, not a prefix: a near miss stays an opaque internal error.
    for (const code of ["LEGACY_ANYTHING", "AUTHORITY_STATE_UNREADABLE", "ROLLING_UNLISTED"])
      expect(publicException(coded(code, "private detail at db.internal:5432"))).toEqual({
        status: 500,
        code: "INTERNAL_ERROR",
        message: "An unexpected error occurred",
      });
  });

  it("preserves the request ID in the public error envelope", () => {
    const status = vi.fn().mockReturnThis();
    const json = vi.fn();
    const host = {
      switchToHttp: () => ({
        getRequest: () => ({ requestId: "request_safe_123456" }),
        getResponse: () => ({ status, json }),
      }),
    } as unknown as ArgumentsHost;

    new ApiErrorFilter().catch(coded("ECONNREFUSED", "connect ECONNREFUSED 127.0.0.1:5432"), host);

    expect(status).toHaveBeenCalledWith(503);
    expect(json).toHaveBeenCalledWith({
      error: {
        code: "DEPENDENCY_UNAVAILABLE",
        message: "A required dependency is unavailable",
      },
      meta: { requestId: "request_safe_123456" },
    });
  });
});

const loginSurfaces = [
  { path: "auth/login", service: TraderAuthService, AuthError: TraderAuthError },
  { path: "admin/auth/login", service: AdminAuthService, AuthError: AdminAuthError },
  { path: "support-agent/auth/login", service: SupportAuthService, AuthError: SupportAuthError },
] as const;

@Module({
  controllers: [TraderAuthController, AdminAuthController, SupportAuthController],
  providers: loginSurfaces.map(({ service, AuthError }) => ({
    provide: service,
    useValue: {
      rateLimit: () => Promise.resolve(),
      login: () =>
        Promise.reject(new AuthError("INVALID_CREDENTIALS", "Invalid email or password")),
    },
  })),
})
class LoginErrorFixture {}

describe("login error HTTP boundary (synthetic services, no database)", () => {
  let app: INestApplication;
  let url: string;

  beforeAll(async () => {
    app = await NestFactory.create(LoginErrorFixture, { logger: false, abortOnError: false });
    app.setGlobalPrefix("api/v1");
    app.use((request: RequestWithId, response: ResponseWithHeader, next: () => void) => {
      attachRequestId(request, response);
      next();
    });
    app.useGlobalFilters(new ApiErrorFilter());
    await app.listen(0, "127.0.0.1");
    url = await app.getUrl();
  });

  afterAll(async () => {
    await app?.close();
  });

  it.each(loginSurfaces)("returns a generic 401 envelope from $path", async ({ path }) => {
    const requestId = "synthetic_login_request_001";
    const response = await fetch(`${url}/api/v1/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-request-id": requestId },
      body: JSON.stringify({ email: "nobody@example.test", password: "Synthetic-wrong-001!" }),
    });

    expect(response.status).toBe(401);
    expect(response.headers.get("x-request-id")).toBe(requestId);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(await response.json()).toEqual({
      error: { code: "INVALID_CREDENTIALS", message: "Invalid email or password" },
      meta: { requestId },
    });
  });
});
