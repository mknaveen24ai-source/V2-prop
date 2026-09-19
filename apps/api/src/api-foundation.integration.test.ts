import { NestFactory } from "@nestjs/core";
import { loadApiConfig } from "@propfirm/config/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "./app.module.js";
import { API_PREFIX, configureApiApplication } from "./application.js";
import { ProcessBtcPayWebhookUseCase } from "./modules/commerce/application/index.js";
import { BtcPayWebhookController } from "./modules/commerce/presentation/btcpay-webhook.controller.js";
import type { INestApplication } from "@nestjs/common";
import type { OpenAPIObject } from "@nestjs/swagger";

// Vitest's source transform does not emit TypeScript constructor metadata.
Reflect.defineMetadata("design:paramtypes", [ProcessBtcPayWebhookUseCase], BtcPayWebhookController);

const EXPECTED_AUTH_ROUTES = [
  "/api/v1/admin/auth/login",
  "/api/v1/admin/auth/logout",
  "/api/v1/admin/auth/logout-all",
  "/api/v1/admin/auth/reauth",
  "/api/v1/admin/auth/refresh",
  "/api/v1/admin/auth/sessions",
  "/api/v1/admin/auth/sessions/{sessionId}",
  "/api/v1/admin/auth/verify-2fa",
  "/api/v1/admin/payments/reviews",
  "/api/v1/admin/payments/{paymentId}/approve",
  "/api/v1/admin/payments/{paymentId}/reject",
  "/api/v1/admin/payments/{paymentId}/review",
  "/api/v1/admin/users",
  "/api/v1/admin/users/search",
  "/api/v1/admin/users/{id}",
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
  "/api/v1/challenge-phases/{phaseId}/reset-order",
  "/api/v1/challenge-products",
  "/api/v1/challenge-products/{id}",
  "/api/v1/challenges",
  "/api/v1/challenges/{challengeId}",
  "/api/v1/challenges/{challengeId}/phases",
  "/api/v1/checkout/affiliate/validate",
  "/api/v1/checkout/coupon/validate",
  "/api/v1/internal/realtime/tickets/consume",
  "/api/v1/me",
  "/api/v1/me/profile",
  "/api/v1/me/security",
  "/api/v1/realtime/ticket",
  "/api/v1/support-agent/auth/login",
  "/api/v1/support-agent/auth/logout",
  "/api/v1/support-agent/auth/logout-all",
  "/api/v1/support-agent/auth/refresh",
  "/api/v1/support-agent/auth/sessions",
  "/api/v1/support-agent/auth/sessions/{sessionId}",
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
  "/api/v1/trading/accounts/{accountId}/orders",
  "/api/v1/trading/accounts/{accountId}/orders/{orderId}/cancel",
  "/api/v1/trading/accounts/{accountId}/positions",
  "/api/v1/trading/accounts/{accountId}/snapshot",
  "/api/v1/trading/symbols",
  "/api/v1/trading/symbols/{symbol}/bars",
  "/api/v1/webhooks/payments/btcpay",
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

  it("keeps ordinary JSON parsing active with raw-body preservation and leaves webhook auth provider-only", async () => {
    const ordinary = await fetch(`${origin}/api/v1/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(ordinary.status).toBe(400);

    const webhook = await fetch(`${origin}/api/v1/webhooks/payments/btcpay`, {
      method: "POST",
      headers: { "content-type": "application/json", "btcpay-sig": "invalid" },
      body: JSON.stringify({}),
    });
    expect(webhook.status).not.toBe(401);
    await expect(webhook.json()).resolves.toMatchObject({
      error: { code: "PAYMENT_WEBHOOK_INVALID" },
    });
  });

  it("requires Trader authentication for Challenge reset orders", async () => {
    const csrf = "reset-order-csrf-proof-0123456789abcdef";
    const config = loadApiConfig();
    const response = await fetch(
      `${origin}/api/v1/challenge-phases/018f47a4-7f2c-7b10-9f3b-62bba1aa0001/reset-order`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost:3000",
          cookie: `${config.cookies.csrfCookieName}=${csrf}`,
          "x-csrf-token": csrf,
          "idempotency-key": "unauthenticated-reset",
        },
        body: "{}",
      },
    );
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "AUTHENTICATION_REQUIRED" },
    });
  });

  it("serves the OpenAPI foundation below the canonical prefix", async () => {
    const response = await fetch(`${origin}/api/v1/docs-json`);
    const body = (await response.json()) as { openapi?: string };

    expect(response.status).toBe(200);
    expect(body.openapi).toBe("3.0.0");
  });
});
