import { NestFactory } from "@nestjs/core";
import { PaymentProviderError } from "@propfirm/providers";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AppModule } from "./app.module.js";
import { API_PREFIX, configureApiApplication } from "./application.js";
import { ProcessPlisioCallbackUseCase } from "./modules/commerce/application/index.js";
import { PlisioCallbackController } from "./modules/commerce/presentation/plisio-callback.controller.js";
import { RuntimeClients } from "./platform/infrastructure/runtime-clients.js";
import { AdminAuthService } from "./modules/auth/admin/admin-auth.service.js";
import { AdminAuthController } from "./modules/auth/admin/admin-auth.controller.js";
import { SupportAuthService } from "./modules/auth/support/support-auth.service.js";
import { SupportAuthController } from "./modules/auth/support/support-auth.controller.js";
import type { INestApplication } from "@nestjs/common";
import type { OpenAPIObject } from "@nestjs/swagger";
import { HealthController } from "./modules/health/health.controller.js";
import { HealthService } from "./modules/health/health.service.js";

// Vitest's source transform does not emit TypeScript constructor metadata.
Reflect.defineMetadata(
  "design:paramtypes",
  [ProcessPlisioCallbackUseCase, RuntimeClients],
  PlisioCallbackController,
);
Reflect.defineMetadata("design:paramtypes", [AdminAuthService], AdminAuthController);
Reflect.defineMetadata("design:paramtypes", [SupportAuthService], SupportAuthController);
Reflect.defineMetadata("design:paramtypes", [HealthService], HealthController);

const EXPECTED_AUTH_ROUTES = [
  "/api/v1/admin/accounts",
  "/api/v1/admin/accounts/{id}",
  "/api/v1/admin/accounts/{id}/deletion-preview",
  "/api/v1/admin/admin-users",
  "/api/v1/admin/admin-users/{id}",
  "/api/v1/admin/admin-users/{id}/access",
  "/api/v1/admin/admin-users/{id}/disable",
  "/api/v1/admin/admin-users/{id}/enable",
  "/api/v1/admin/admin-users/{id}/revoke-sessions",
  "/api/v1/admin/audit",
  "/api/v1/admin/audit/{id}",
  "/api/v1/admin/auth/login",
  "/api/v1/admin/auth/logout",
  "/api/v1/admin/auth/logout-all",
  "/api/v1/admin/auth/reauth",
  "/api/v1/admin/auth/refresh",
  "/api/v1/admin/auth/sessions",
  "/api/v1/admin/auth/sessions/{sessionId}",
  "/api/v1/admin/auth/verify-2fa",
  "/api/v1/admin/break-glass",
  "/api/v1/admin/break-glass/accounts/{id}/balance-preview",
  "/api/v1/admin/break-glass/accounts/{id}/force-balance",
  "/api/v1/admin/break-glass/activate",
  "/api/v1/admin/break-glass/order-halt",
  "/api/v1/admin/break-glass/revoke",
  "/api/v1/admin/bundles",
  "/api/v1/admin/challenge-reviews",
  "/api/v1/admin/challenge-reviews/{attemptId}",
  "/api/v1/admin/challenge-reviews/{attemptId}/decision",
  "/api/v1/admin/competitions",
  "/api/v1/admin/competitions/{competitionId}",
  "/api/v1/admin/competitions/{competitionId}/actions/{action}",
  "/api/v1/admin/competitions/{competitionId}/cancel",
  "/api/v1/admin/competitions/{competitionId}/entries/{entryId}/correct",
  "/api/v1/admin/competitions/{competitionId}/entries/{entryId}/disqualify",
  "/api/v1/admin/competitions/{competitionId}/health",
  "/api/v1/admin/competitions/{competitionId}/open-registration",
  "/api/v1/admin/competitions/{competitionId}/participants",
  "/api/v1/admin/competitions/{competitionId}/reconciliation",
  "/api/v1/admin/competitions/{competitionId}/rewards",
  "/api/v1/admin/competitions/{competitionId}/test-participants",
  "/api/v1/admin/funded",
  "/api/v1/admin/funded/{id}/activate",
  "/api/v1/admin/governance",
  "/api/v1/admin/governance/{id}/decision",
  "/api/v1/admin/insights/analytics",
  "/api/v1/admin/insights/models",
  "/api/v1/admin/insights/overview",
  "/api/v1/admin/inventory",
  "/api/v1/admin/inventory/windows",
  "/api/v1/admin/inventory/windows/{id}",
  "/api/v1/admin/invitations/complete",
  "/api/v1/admin/invitations/setup",
  "/api/v1/admin/kyc",
  "/api/v1/admin/kyc/document-access/{token}",
  "/api/v1/admin/kyc/documents/{documentId}/access",
  "/api/v1/admin/kyc/{caseId}",
  "/api/v1/admin/kyc/{caseId}/decision",
  "/api/v1/admin/kyc/{caseId}/start-review",
  "/api/v1/admin/payments",
  "/api/v1/admin/payments/{paymentId}",
  "/api/v1/admin/payments/{paymentId}/manual-inventory-fulfill",
  "/api/v1/admin/payments/{paymentId}/manual-review",
  "/api/v1/admin/payments/{paymentId}/reconcile",
  "/api/v1/admin/payments/{paymentId}/retry-fulfillment",
  "/api/v1/admin/payouts",
  "/api/v1/admin/payouts/competition-prizes",
  "/api/v1/admin/payouts/competition-prizes/{payoutId}/paid",
  "/api/v1/admin/payouts/competition-prizes/{payoutId}/transition",
  "/api/v1/admin/payouts/{payoutId}/paid",
  "/api/v1/admin/payouts/{payoutId}/transition",
  "/api/v1/admin/products",
  "/api/v1/admin/products/{modelId}/rules",
  "/api/v1/admin/system-health",
  "/api/v1/admin/users",
  "/api/v1/admin/users/search",
  "/api/v1/admin/users/{id}",
  "/api/v1/admin/users/{id}/journey",
  "/api/v1/admin/users/{id}/logout-all",
  "/api/v1/admin/users/{id}/reactivate",
  "/api/v1/admin/users/{id}/sessions",
  "/api/v1/admin/users/{id}/suspend",
  "/api/v1/auth/forgot-password",
  "/api/v1/auth/login",
  "/api/v1/auth/logout",
  "/api/v1/auth/logout-all",
  "/api/v1/auth/refresh",
  "/api/v1/auth/register",
  "/api/v1/auth/resend-verification",
  "/api/v1/auth/reset-password",
  "/api/v1/auth/sessions",
  "/api/v1/auth/sessions/{sessionId}",
  "/api/v1/auth/verify-email",
  "/api/v1/challenge-checkouts/{checkoutId}/payment",
  "/api/v1/challenge-checkouts/{checkoutId}/payments",
  "/api/v1/challenge-orders",
  "/api/v1/challenge-orders/{id}",
  "/api/v1/challenge-phases/{phaseId}",
  "/api/v1/challenge-phases/{phaseId}/progress",
  "/api/v1/challenge-products",
  "/api/v1/challenge-products/{id}",
  "/api/v1/challenges",
  "/api/v1/challenges/{challengeId}",
  "/api/v1/challenges/{challengeId}/phases",
  "/api/v1/checkout/affiliate/validate",
  "/api/v1/checkout/coupon/validate",
  "/api/v1/competitions",
  "/api/v1/competitions/rewards/me",
  "/api/v1/competitions/{competitionId}",
  "/api/v1/competitions/{competitionId}/entry",
  "/api/v1/competitions/{competitionId}/join",
  "/api/v1/competitions/{competitionId}/leaderboard",
  "/api/v1/competitions/{competitionId}/leaderboard/me",
  "/api/v1/competitions/{competitionId}/my-entry",
  "/api/v1/competitions/{competitionId}/register",
  "/api/v1/competitions/{competitionId}/rules",
  "/api/v1/funded",
  "/api/v1/health/live",
  "/api/v1/health/ready",
  "/api/v1/internal/competitions/awards/{awardId}/fulfill-free-challenge",
  "/api/v1/internal/payments/reconcile",
  "/api/v1/internal/realtime/tickets/consume",
  "/api/v1/kyc",
  "/api/v1/kyc/{caseId}/submissions",
  "/api/v1/me",
  "/api/v1/me/profile",
  "/api/v1/me/security",
  "/api/v1/payouts",
  "/api/v1/payouts/competition-prizes",
  "/api/v1/payouts/eligibility",
  "/api/v1/realtime/ticket",
  "/api/v1/support-agent/auth/login",
  "/api/v1/support-agent/auth/logout",
  "/api/v1/support-agent/auth/logout-all",
  "/api/v1/support-agent/auth/refresh",
  "/api/v1/support-agent/auth/sessions",
  "/api/v1/support-agent/auth/sessions/{sessionId}",
  "/api/v1/support-agent/competitions",
  "/api/v1/support-agent/queues",
  "/api/v1/support-agent/tickets",
  "/api/v1/support-agent/tickets/search",
  "/api/v1/support-agent/tickets/{id}",
  "/api/v1/support-agent/tickets/{id}/claim",
  "/api/v1/support-agent/tickets/{id}/escalate",
  "/api/v1/support-agent/tickets/{id}/internal-notes",
  "/api/v1/support-agent/tickets/{id}/messages",
  "/api/v1/support-agent/tickets/{id}/release",
  "/api/v1/support-agent/tickets/{id}/reopen",
  "/api/v1/support-agent/tickets/{id}/resolve",
  "/api/v1/support-agent/tickets/{id}/transfer",
  "/api/v1/support/tickets",
  "/api/v1/support/tickets/{id}",
  "/api/v1/support/tickets/{id}/messages",
  "/api/v1/support/tickets/{id}/reopen",
  "/api/v1/trading/accounts",
  "/api/v1/trading/accounts/{accountId}/analytics",
  "/api/v1/trading/accounts/{accountId}/orders",
  "/api/v1/trading/accounts/{accountId}/orders/{orderId}/cancel",
  "/api/v1/trading/accounts/{accountId}/positions",
  "/api/v1/trading/accounts/{accountId}/positions/{positionId}/close",
  "/api/v1/trading/accounts/{accountId}/snapshot",
  "/api/v1/trading/accounts/{accountId}/trade-history",
  "/api/v1/trading/symbols",
  "/api/v1/trading/symbols/{symbol}/bars",
  "/api/v1/webhooks/payments/plisio",
];

describe("live API foundation", () => {
  let app: INestApplication;
  let openApi: OpenAPIObject;
  let origin: string;

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, {
      abortOnError: false,
      logger: false,
      rawBody: true,
    });
    openApi = configureApiApplication(app);
    await app.listen(0, "127.0.0.1");
    origin = await app.getUrl();
  });

  afterAll(async () => {
    if (app !== undefined) await app.close();
  });

  it("uses only /api/v1 and publishes every implemented surface", async () => {
    expect(API_PREFIX).toBe("api/v1");
    expect(Object.keys(openApi.paths).sort()).toEqual(EXPECTED_AUTH_ROUTES);

    const unprefixed = await fetch(`${origin}/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(unprefixed.status).toBe(404);
  });

  it.each([
    "/api/v1/admin/insights/overview",
    "/api/v1/admin/insights/models",
    "/api/v1/admin/audit",
    "/api/v1/admin/admin-users",
    "/api/v1/admin/governance",
    "/api/v1/admin/users/00000000-0000-4000-8000-000000000001/journey",
  ])("keeps %s behind the admin cookie", async (path) => {
    const response = await fetch(`${origin}${path}`);
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "AUTHENTICATION_REQUIRED" },
    });
  });

  it("returns validated request IDs and a safe Zod error envelope", async () => {
    const response = await fetch(`${origin}/api/v1/auth/register`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-request-id": "request_1234567890abcdef",
      },
      body: "{}",
    });
    const body = (await response.json()) as Record<string, unknown>;

    expect(response.status).toBe(400);
    expect(response.headers.get("x-request-id")).toBe("request_1234567890abcdef");
    expect(body).toMatchObject({
      error: { code: "VALIDATION_FAILED", message: "Request validation failed" },
      meta: { requestId: "request_1234567890abcdef" },
    });
    expect(JSON.stringify(body)).not.toMatch(/stack|password_hash|constraint/i);
  });

  it("allows credentialed CORS only for configured origins", async () => {
    const allowed = await fetch(`${origin}/api/v1/auth/login`, {
      method: "OPTIONS",
      headers: {
        origin: "http://localhost:3000",
        "access-control-request-method": "POST",
      },
    });
    expect(allowed.headers.get("access-control-allow-origin")).toBe("http://localhost:3000");
    expect(allowed.headers.get("access-control-allow-credentials")).toBe("true");

    const denied = await fetch(`${origin}/api/v1/auth/login`, {
      method: "OPTIONS",
      headers: {
        origin: "https://evil.example",
        "access-control-request-method": "POST",
      },
    });
    expect(denied.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("requires Origin and CSRF proof before cookie-authenticated mutations", async () => {
    const response = await fetch(`${origin}/api/v1/auth/logout`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    const body = (await response.json()) as Record<string, unknown>;

    expect(response.status).toBe(403);
    expect(body).toMatchObject({ error: { code: "ORIGIN_NOT_ALLOWED" } });
  });

  it.each([
    ["admin", "/api/v1/admin/auth/refresh", "pf_admin_refresh", "pf_csrf"],
    ["support", "/api/v1/support-agent/auth/refresh", "pf_support_refresh", "pf_support_csrf"],
  ] as const)(
    "protects %s refresh before rotating its credential",
    async (surface, path, refreshCookie, csrfCookie) => {
      const service = surface === "admin" ? app.get(AdminAuthService) : app.get(SupportAuthService);
      const rateLimit = vi.spyOn(service, "rateLimit").mockResolvedValue(undefined);
      const rotate = vi.spyOn(service, "refresh").mockResolvedValue({
        accessToken: "next-access",
        refreshCredential: "next-refresh",
        expiresIn: 300,
      });
      const csrf = "a".repeat(48);
      const cookie = `${refreshCookie}=opaque-refresh; ${csrfCookie}=${csrf}`;
      const send = (originHeader?: string, csrfHeader?: string) =>
        fetch(`${origin}${path}`, {
          method: "POST",
          headers: {
            cookie,
            ...(originHeader === undefined ? {} : { origin: originHeader }),
            ...(csrfHeader === undefined ? {} : { "x-csrf-token": csrfHeader }),
          },
        });

      try {
        for (const [requestOrigin, requestCsrf, code] of [
          [undefined, csrf, "ORIGIN_NOT_ALLOWED"],
          ["https://evil.example", csrf, "ORIGIN_NOT_ALLOWED"],
          ["http://localhost:3000", undefined, "CSRF_VALIDATION_FAILED"],
          ["http://localhost:3000", "b".repeat(48), "CSRF_VALIDATION_FAILED"],
        ] as const) {
          const response = await send(requestOrigin, requestCsrf);
          expect(response.status).toBe(403);
          expect(await response.json()).toMatchObject({ error: { code } });
        }
        expect(rateLimit).not.toHaveBeenCalled();
        expect(rotate).not.toHaveBeenCalled();

        const accepted = await send("http://localhost:3000", csrf);
        expect(accepted.status).toBe(201);
        expect(await accepted.json()).toMatchObject({ data: { refreshed: true } });
        expect(accepted.headers.get("set-cookie")).toContain(refreshCookie);
        expect(rateLimit).toHaveBeenCalledOnce();
        expect(rotate).toHaveBeenCalledExactlyOnceWith("opaque-refresh");
      } finally {
        rateLimit.mockRestore();
        rotate.mockRestore();
      }
    },
  );

  it("keeps ordinary JSON parsing active with raw-body preservation and leaves webhook auth provider-only", async () => {
    const ordinary = await fetch(`${origin}/api/v1/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(ordinary.status).toBe(400);

    const clients = app.get(RuntimeClients);
    const rateLimit = vi.spyOn(clients.redis, "eval").mockResolvedValue([1, 60]);
    const callback = app.get(ProcessPlisioCallbackUseCase);
    const execute = vi.spyOn(callback, "execute").mockImplementation((rawBody) => {
      expect(Buffer.isBuffer(rawBody)).toBe(true);
      expect(rawBody.toString("utf8")).toBe("{}");
      throw new PaymentProviderError(
        "PAYMENT_CALLBACK_INVALID",
        "Test callback signature is invalid",
        false,
      );
    });
    try {
      const webhook = await fetch(`${origin}/api/v1/webhooks/payments/plisio`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(webhook.status).not.toBe(401);
      await expect(webhook.json()).resolves.toMatchObject({
        error: { code: "PAYMENT_CALLBACK_INVALID" },
      });
    } finally {
      execute.mockRestore();
      rateLimit.mockRestore();
    }
  });

  it("keeps paid Challenge reset orders unreachable in the target runtime", async () => {
    const response = await fetch(
      `${origin}/api/v1/challenge-phases/018f47a4-7f2c-7b10-9f3b-62bba1aa0001/reset-order`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      },
    );
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "REQUEST_FAILED" },
    });
  });

  it("serves the OpenAPI foundation below the canonical prefix", async () => {
    const response = await fetch(`${origin}/api/v1/docs-json`);
    const body = (await response.json()) as { openapi?: string };

    expect(response.status).toBe(200);
    expect(body.openapi).toBe("3.0.0");
  });

  it("serves unauthenticated liveness without framework disclosure", async () => {
    const response = await fetch(`${origin}/api/v1/health/live`);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ status: "alive" });
    expect(response.headers.get("x-powered-by")).toBeNull();
  });
});
