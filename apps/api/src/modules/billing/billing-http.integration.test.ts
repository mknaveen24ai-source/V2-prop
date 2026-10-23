import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { Module, type INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { loadApiConfig } from "@propfirm/config/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiErrorFilter } from "../../platform/http/api-error.filter.js";
import { AUTH_COOKIES } from "../../platform/security/auth-surface.js";
import { TraderAuthService } from "../auth/trader/index.js";
import { BillingApiController } from "./billing-api.controller.js";
import { WeeklyBillingService } from "./weekly-billing-service.js";
import { InitiateBillingPayment } from "./initiate-billing-payment.js";

const user = randomUUID(),
  product = randomUUID(),
  subscription = randomUUID(),
  obligation = randomUUID();
const clients = {
  connect: vi.fn(() => Promise.resolve()),
  redis: { eval: vi.fn(() => Promise.resolve([1, 60])) },
};
const billing = {
  previewCoupon: vi.fn(() => Promise.resolve({ free: true, finalAmount: "0.00000000" })),
  purchase: vi.fn(() =>
    Promise.resolve({ subscriptionId: subscription, obligationId: obligation }),
  ),
  createPaymentObligation: vi.fn(() => Promise.resolve({ obligationId: obligation })),
  eligibility: vi.fn(() => Promise.resolve({ billingEntitled: false })),
};
const payment = {
  execute: vi.fn(() => Promise.resolve({ paymentId: randomUUID() })),
  status: vi.fn(() => Promise.resolve({ status: "AWAITING_PAYMENT" })),
};
const auth = {
  authenticate: vi.fn((token: string) =>
    token === "trader-valid"
      ? Promise.resolve({ subjectId: user })
      : Promise.reject(new Error("AUTHENTICATION_REQUIRED")),
  ),
  // S-07 checkout window; the limiter itself is covered by auth-persistence integration tests.
  rateLimitRequest: vi.fn(() => Promise.resolve()),
};
@Module({
  controllers: [BillingApiController],
  providers: [
    { provide: RuntimeClients, useValue: clients },
    { provide: WeeklyBillingService, useValue: billing },
    { provide: InitiateBillingPayment, useValue: payment },
    { provide: TraderAuthService, useValue: auth },
  ],
})
class BillingHttpFixture {}
describe("billing API HTTP trust boundaries", () => {
  let app: INestApplication, url: string;
  const config = loadApiConfig();
  const cookie = `${AUTH_COOKIES.TRADER.access}=trader-valid; ${config.cookies.csrfCookieName}=cccccccccccccccccccccccccccccccc`;
  const mutationHeaders = {
    "content-type": "application/json",
    cookie,
    origin: config.corsAllowedOrigins[0]!,
    "x-csrf-token": "cccccccccccccccccccccccccccccccc",
    "idempotency-key": "billing-http-key",
  };
  beforeAll(async () => {
    app = await NestFactory.create(BillingHttpFixture, { logger: false, abortOnError: false });
    app.setGlobalPrefix("api/v1");
    app.useGlobalFilters(new ApiErrorFilter());
    await app.listen(0, "127.0.0.1");
    url = await app.getUrl();
  });
  afterAll(async () => {
    if (app) await app.close();
  });
  beforeEach(() => {
    vi.clearAllMocks();
    clients.redis.eval.mockResolvedValue([1, 60]);
  });
  async function post(path: string, body: unknown, headers = mutationHeaders) {
    return fetch(`${url}/api/v1/billing${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
  }
  it("accepts coupon preview and immutable version through the authenticated rate gate", async () => {
    const body = { productId: product, couponCode: "FREE100", couponVersion: "0" };
    expect((await post("/subscriptions", body)).status).toBe(201);
    expect(billing.purchase).toHaveBeenCalledWith({
      ...body,
      userId: user,
      idempotencyKey: "billing-http-key",
    });
    expect(clients.redis.eval).toHaveBeenCalled();
  });
  it("rate limits coupon enumeration before consulting promotion authority", async () => {
    clients.redis.eval.mockResolvedValue([31, 60]);
    const r = await post("/coupons/preview", {
      productId: product,
      couponCode: "FREE100",
      purpose: "SUBSCRIPTION_PURCHASE",
    });
    expect(r.status).toBe(429);
    expect(billing.previewCoupon).not.toHaveBeenCalled();
  });
  it("authorizes a trader purchase and sends server ownership and idempotency to the domain", async () => {
    const result = await post("/subscriptions", { productId: product, affiliateCode: "CODE" });
    expect(result.status).toBe(201);
    expect(billing.purchase).toHaveBeenCalledWith({
      userId: user,
      productId: product,
      affiliateCode: "CODE",
      idempotencyKey: "billing-http-key",
    });
    // S-07: the purchase consumes the authenticated trader's checkout window first.
    expect(auth.rateLimitRequest).toHaveBeenCalledWith("checkout", expect.any(String), user);
  });
  it.each([
    { productId: product, price: "1" },
    { productId: product, accountSize: "5000" },
    { productId: product, userId: randomUUID() },
    { productId: product, couponCode: "FREE", amount: "0" },
  ])("rejects unauthorized purchase fields %#", async (body) => {
    expect((await post("/subscriptions", body)).status).toBe(400);
    expect(billing.purchase).not.toHaveBeenCalled();
  });
  it("rejects absent session, Admin/Support token, wrong Origin and CSRF", async () => {
    expect(
      (
        await post(
          "/subscriptions",
          { productId: product },
          {
            ...mutationHeaders,
            cookie: `${config.cookies.csrfCookieName}=cccccccccccccccccccccccccccccccc`,
          },
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await post(
          "/subscriptions",
          { productId: product },
          {
            ...mutationHeaders,
            cookie: `${AUTH_COOKIES.TRADER.access}=admin-token; ${config.cookies.csrfCookieName}=cccccccccccccccccccccccccccccccc`,
          },
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await post(
          "/subscriptions",
          { productId: product },
          { ...mutationHeaders, origin: "https://attacker.test" },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await post(
          "/subscriptions",
          { productId: product },
          { ...mutationHeaders, "x-csrf-token": "wrong" },
        )
      ).status,
    ).toBe(403);
    expect(billing.purchase).not.toHaveBeenCalled();
  });
  it("requires a bounded idempotency key", async () => {
    expect(
      (
        await post(
          "/subscriptions",
          { productId: product },
          { ...mutationHeaders, "idempotency-key": "" },
        )
      ).status,
    ).toBe(400);
    expect(billing.purchase).not.toHaveBeenCalled();
  });
  it("accepts only authorized renewal/unlock purposes", async () => {
    expect(
      (await post(`/subscriptions/${subscription}/obligations`, { purpose: "FUNDED_UNLOCK" }))
        .status,
    ).toBe(201);
    expect(billing.createPaymentObligation).toHaveBeenCalledWith({
      userId: user,
      subscriptionId: subscription,
      purpose: "FUNDED_UNLOCK",
      idempotencyKey: "billing-http-key",
    });
    expect(
      (await post(`/subscriptions/${subscription}/obligations`, { purpose: "FUNDED_RESET" }))
        .status,
    ).toBe(400);
  });
  it("creates invoices with no client price/provider settlement fields", async () => {
    expect((await post(`/obligations/${obligation}/payments`, {})).status).toBe(201);
    expect(payment.execute).toHaveBeenCalledWith({
      userId: user,
      obligationId: obligation,
      idempotencyKey: "billing-http-key",
    });
    expect(
      (await post(`/obligations/${obligation}/payments`, { status: "CONFIRMED", price: 1 })).status,
    ).toBe(400);
  });
  it("authenticates eligibility/payment reads and scopes them to the trader", async () => {
    expect(
      (await fetch(`${url}/api/v1/billing/subscriptions/${subscription}/eligibility`)).status,
    ).toBe(401);
    expect(
      (
        await fetch(`${url}/api/v1/billing/subscriptions/${subscription}/eligibility`, {
          headers: { cookie },
        })
      ).status,
    ).toBe(200);
    expect(billing.eligibility).toHaveBeenCalledWith(user, subscription);
    expect(
      (await fetch(`${url}/api/v1/billing/payments/${obligation}`, { headers: { cookie } })).status,
    ).toBe(200);
    expect(payment.status).toHaveBeenCalledWith(user, obligation);
  });
});
