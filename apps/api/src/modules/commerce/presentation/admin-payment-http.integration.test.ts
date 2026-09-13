import { Module, type INestApplication } from "@nestjs/common";
import { APP_FILTER, NestFactory } from "@nestjs/core";
import { loadApiConfig, type ApiConfig } from "@propfirm/config/server";
import type { SessionPrincipal } from "@propfirm/shared/auth";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { API_PREFIX, configureApiApplication } from "../../../application.js";
import { ApiErrorFilter } from "../../../platform/http/api-error.filter.js";
import { AUTH_COOKIES } from "../../../platform/security/auth-surface.js";
import { AdminAuthService } from "../../auth/admin/index.js";
import { AdminPaymentReviewUseCases } from "../application/index.js";
import { AdminPaymentApiController } from "./admin-payment-api.controller.js";

const PAYMENT_ID = "37000000-0000-4000-8000-000000000001";
const ADMIN_ID = "37000000-0000-4000-8000-000000000002";
const calls: string[] = [];

const adminPrincipal: SessionPrincipal = Object.freeze({
  subjectId: ADMIN_ID,
  sessionId: "37000000-0000-4000-8000-000000000003",
  surface: "ADMIN",
  role: "SUPER_ADMIN",
  tokenVersion: 1n,
});

const adminAuthDouble = {
  authenticate(token: string): Promise<SessionPrincipal> {
    if (token === "admin-token") return Promise.resolve(adminPrincipal);
    if (token === "forged-support-token") {
      return Promise.resolve({ ...adminPrincipal, surface: "SUPPORT", role: "SUPPORT_AGENT" });
    }
    return Promise.reject(new Error("AUTHENTICATION_REQUIRED"));
  },
};

const reviewDouble = {
  list(limit: number, offset: number) {
    calls.push(`list:${limit}:${offset}`);
    return Promise.resolve({
      items: [{ paymentId: PAYMENT_ID, status: "MISMATCH_REVIEW" }],
      pagination: { limit, offset, hasMore: false },
    });
  },
  detail(paymentId: string) {
    calls.push(`detail:${paymentId}`);
    return Promise.resolve({
      paymentId,
      status: "MISMATCH_REVIEW",
      checkoutStatus: "AWAITING_PAYMENT",
      orders: [],
      events: [],
      decision: null,
    });
  },
  approve(input: { readonly publicPaymentId: string; readonly reason: string }) {
    calls.push(`approve:${input.publicPaymentId}:${input.reason}`);
    return Promise.resolve({ paymentId: input.publicPaymentId, decision: "APPROVED" });
  },
  reject(input: { readonly publicPaymentId: string; readonly reason: string }) {
    calls.push(`reject:${input.publicPaymentId}:${input.reason}`);
    return Promise.resolve({ paymentId: input.publicPaymentId, decision: "REJECTED" });
  },
};

Reflect.defineMetadata(
  "design:paramtypes",
  [AdminPaymentReviewUseCases, AdminAuthService],
  AdminPaymentApiController,
);

@Module({
  controllers: [AdminPaymentApiController],
  providers: [
    { provide: AdminPaymentReviewUseCases, useValue: reviewDouble },
    { provide: AdminAuthService, useValue: adminAuthDouble },
    { provide: APP_FILTER, useClass: ApiErrorFilter },
  ],
})
class AdminPaymentHttpTestModule {}

describe("Day 37 admin payment review HTTP boundaries", () => {
  let app: INestApplication;
  let origin: string;
  let config: ApiConfig;
  const csrf = "admin-payment-csrf-proof-0123456789abcdef";
  const originalEnvironment = {
    APP_ENV: process.env["APP_ENV"],
    NODE_ENV: process.env["NODE_ENV"],
    DATABASE_URL: process.env["DATABASE_URL"],
    REDIS_URL: process.env["REDIS_URL"],
  };

  beforeAll(async () => {
    process.env["APP_ENV"] = "test";
    process.env["NODE_ENV"] = "test";
    process.env["DATABASE_URL"] = "postgresql://test:test@127.0.0.1:5432/admin_payment_http_test";
    process.env["REDIS_URL"] = "redis://127.0.0.1:6379/15";
    config = loadApiConfig();
    app = await NestFactory.create(AdminPaymentHttpTestModule, {
      abortOnError: false,
      logger: false,
    });
    configureApiApplication(app, config);
    await app.listen(0, "127.0.0.1");
    origin = await app.getUrl();
  });

  beforeEach(() => {
    calls.length = 0;
  });

  afterAll(async () => {
    if (app !== undefined) await app.close();
    for (const [key, value] of Object.entries(originalEnvironment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  function cookie(token = "admin-token"): string {
    return `${AUTH_COOKIES.ADMIN.access}=${token}; ${config.cookies.csrfCookieName}=${csrf}`;
  }

  function mutation(
    action: "approve" | "reject",
    body: Readonly<Record<string, unknown>> = { reason: "Reviewed against provider evidence" },
    headers: Readonly<Record<string, string>> = {},
  ) {
    return fetch(`${origin}/${API_PREFIX}/admin/payments/${PAYMENT_ID}/${action}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: cookie(),
        origin: "http://localhost:3000",
        "x-csrf-token": csrf,
        ...headers,
      },
      body: JSON.stringify(body),
    });
  }

  it("allows SUPER_ADMIN paginated queue and detail reads", async () => {
    const queue = await fetch(`${origin}/${API_PREFIX}/admin/payments/reviews?limit=25&offset=50`, {
      headers: { cookie: cookie() },
    });
    expect(queue.status).toBe(200);
    await expect(queue.json()).resolves.toMatchObject({
      data: { pagination: { limit: 25, offset: 50, hasMore: false } },
    });
    const detail = await fetch(`${origin}/${API_PREFIX}/admin/payments/${PAYMENT_ID}/review`, {
      headers: { cookie: cookie() },
    });
    expect(detail.status).toBe(200);
    await expect(detail.json()).resolves.toMatchObject({
      data: {
        paymentId: PAYMENT_ID,
        checkoutStatus: "AWAITING_PAYMENT",
        orders: [],
      },
    });
    expect(calls).toEqual([`list:25:50`, `detail:${PAYMENT_ID}`]);
  });

  it.each(["approve", "reject"] as const)(
    "allows SUPER_ADMIN to %s with CSRF and a strict bounded reason",
    async (action) => {
      const response = await mutation(action);
      expect(response.status).toBe(201);
      await expect(response.json()).resolves.toMatchObject({
        data: { paymentId: PAYMENT_ID, decision: action === "approve" ? "APPROVED" : "REJECTED" },
      });
    },
  );

  it("requires CSRF before either financial mutation", async () => {
    for (const action of ["approve", "reject"] as const) {
      const response = await fetch(
        `${origin}/${API_PREFIX}/admin/payments/${PAYMENT_ID}/${action}`,
        {
          method: "POST",
          headers: { "content-type": "application/json", cookie: cookie() },
          body: JSON.stringify({ reason: "No CSRF" }),
        },
      );
      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toMatchObject({
        error: { code: "ORIGIN_NOT_ALLOWED" },
      });
    }
    expect(calls).toHaveLength(0);
  });

  it.each([
    ["trader", `${AUTH_COOKIES.TRADER.access}=trader-token`],
    ["support", `${AUTH_COOKIES.SUPPORT.access}=support-token`],
    ["unauthenticated", ""],
  ])("blocks a %s session from financial mutation", async (_case, surfaceCookie) => {
    const response = await mutation(
      "approve",
      { reason: "Forbidden" },
      {
        cookie: `${surfaceCookie}; ${config.cookies.csrfCookieName}=${csrf}`,
      },
    );
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "AUTHENTICATION_REQUIRED" },
    });
    expect(calls).toHaveLength(0);
  });

  it("rejects a forged cross-surface principal", async () => {
    const response = await mutation(
      "approve",
      { reason: "Forbidden" },
      {
        cookie: cookie("forged-support-token"),
      },
    );
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "AUTH_SURFACE_DENIED" },
    });
  });

  it("rejects invalid payment IDs and unsafe decision bodies", async () => {
    const invalidId = await fetch(`${origin}/${API_PREFIX}/admin/payments/not-a-uuid/approve`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: cookie(),
        origin: "http://localhost:3000",
        "x-csrf-token": csrf,
      },
      body: JSON.stringify({ reason: "Reviewed" }),
    });
    expect(invalidId.status).toBe(400);
    for (const body of [
      { reason: "" },
      { reason: "x".repeat(2_001) },
      { reason: "Reviewed", receivedAmount: "1000000" },
    ]) {
      const response = await mutation("reject", body);
      expect(response.status).toBe(400);
    }
    expect(calls).toHaveLength(0);
  });

  it("exposes no refund route", async () => {
    const response = await fetch(`${origin}/${API_PREFIX}/admin/payments/${PAYMENT_ID}/refund`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: cookie(),
        origin: "http://localhost:3000",
        "x-csrf-token": csrf,
      },
      body: JSON.stringify({ reason: "Refund" }),
    });
    expect(response.status).toBe(404);
    expect(calls).toHaveLength(0);
  });
});
