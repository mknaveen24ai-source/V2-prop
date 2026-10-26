import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { Module, type INestApplication, type Provider } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { loadApiConfig } from "@propfirm/config/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiErrorFilter } from "../../platform/http/api-error.filter.js";
import { AUTH_COOKIES } from "../../platform/security/auth-surface.js";
import { TraderAuthService } from "../auth/trader/index.js";
import { COMPLIANCE_GATES } from "../compliance/infrastructure/index.js";
import { jurisdictionRestricted } from "../compliance/domain/index.js";
import { PolicyService } from "../policies/application/index.js";
import { BillingApiController } from "./billing-api.controller.js";
import { WeeklyBillingService } from "./weekly-billing-service.js";
import { InitiateBillingPayment } from "./initiate-billing-payment.js";

const user = randomUUID(),
  product = randomUUID(),
  subscription = randomUUID(),
  obligation = randomUUID();
const clients = {
  database: { marker: "database" },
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
// F-03 / L-03 collaborators: the real services are covered by their own integration tests.
const gates = {
  assertCheckoutAllowed: vi.fn<(...args: unknown[]) => Promise<void>>(() => Promise.resolve()),
};
const policies = {
  recordCheckoutAcceptances: vi.fn<(...args: unknown[]) => Promise<void>>(() => Promise.resolve()),
};
@Module({
  controllers: [BillingApiController],
  providers: [
    { provide: RuntimeClients, useValue: clients },
    { provide: COMPLIANCE_GATES, useValue: gates },
    { provide: PolicyService, useValue: policies },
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
  async function post(
    path: string,
    body: unknown,
    headers: Record<string, string> = mutationHeaders,
  ) {
    return fetch(`${url}/api/v1/billing${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
  }
  it("accepts coupon preview and immutable version through the authenticated rate gate", async () => {
    const body = { productId: product, couponCode: "FREE100", couponVersion: "0" };
    expect((await post("/subscriptions", { ...body, acceptCheckoutPolicies: true })).status).toBe(
      201,
    );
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
    const result = await post("/subscriptions", {
      productId: product,
      affiliateCode: "CODE",
      acceptCheckoutPolicies: true,
    });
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
  it("D-49: records the checkout acceptances and checks the country before the purchase runs", async () => {
    const order: string[] = [];
    gates.assertCheckoutAllowed.mockImplementationOnce(() => {
      order.push("gates");
      return Promise.resolve();
    });
    policies.recordCheckoutAcceptances.mockImplementationOnce(() => {
      order.push("acceptances");
      return Promise.resolve();
    });
    billing.purchase.mockImplementationOnce(() => {
      order.push("purchase");
      return Promise.resolve({ subscriptionId: subscription, obligationId: obligation });
    });
    const response = await post(
      "/subscriptions",
      { productId: product, acceptCheckoutPolicies: true },
      { ...mutationHeaders, "user-agent": "billing-http-agent" },
    );
    expect(response.status).toBe(201);
    expect(order).toEqual(["gates", "acceptances", "purchase"]);
    expect(gates.assertCheckoutAllowed).toHaveBeenCalledWith(clients.database, {
      userId: user,
      ip: expect.any(String) as string,
    });
    expect(policies.recordCheckoutAcceptances).toHaveBeenCalledWith(user, true, {
      ip: expect.any(String) as string,
      userAgent: "billing-http-agent",
    });
    // The consent flag is evidence for the policy service only; the domain never sees it.
    expect(billing.purchase).toHaveBeenCalledWith({
      userId: user,
      productId: product,
      idempotencyKey: "billing-http-key",
    });
  });
  it.each([
    ["missing", {}],
    ["false", { acceptCheckoutPolicies: false }],
  ])("D-49: refuses a purchase when the checkout consent is %s", async (_label, consent) => {
    const response = await post("/subscriptions", { productId: product, ...consent });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: { code: "POLICY_CHECKOUT_ACCEPTANCE_REQUIRED" },
    });
    expect(policies.recordCheckoutAcceptances).not.toHaveBeenCalled();
    expect(billing.purchase).not.toHaveBeenCalled();
  });
  it("D-49: a non-boolean consent value is a validation error, never accepted", async () => {
    for (const acceptCheckoutPolicies of ["true", 1, null]) {
      const response = await post("/subscriptions", { productId: product, acceptCheckoutPolicies });
      expect(response.status).toBe(400);
    }
    expect(policies.recordCheckoutAcceptances).not.toHaveBeenCalled();
    expect(billing.purchase).not.toHaveBeenCalled();
  });
  it("F-03: a restricted country at checkout is refused (403) before any acceptance or purchase", async () => {
    gates.assertCheckoutAllowed.mockRejectedValueOnce(jurisdictionRestricted(["KYC"]));
    const response = await post("/subscriptions", {
      productId: product,
      acceptCheckoutPolicies: true,
    });
    expect(response.status).toBe(403);
    const body = (await response.json()) as { error: { code: string; message: string } };
    expect(body.error).toEqual({
      code: "JURISDICTION_RESTRICTED",
      message: "This service is not available for your location.",
    });
    expect(policies.recordCheckoutAcceptances).not.toHaveBeenCalled();
    expect(billing.purchase).not.toHaveBeenCalled();
  });
  it("F-03: paying a billing obligation re-checks the country (403 and no invoice)", async () => {
    expect((await post(`/obligations/${obligation}/payments`, {})).status).toBe(201);
    expect(gates.assertCheckoutAllowed).toHaveBeenCalledWith(clients.database, {
      userId: user,
      ip: expect.any(String) as string,
    });
    gates.assertCheckoutAllowed.mockRejectedValueOnce(jurisdictionRestricted(["PROFILE"]));
    payment.execute.mockClear();
    expect((await post(`/obligations/${obligation}/payments`, {})).status).toBe(403);
    expect(payment.execute).not.toHaveBeenCalled();
  });
  it.each([
    { productId: product, price: "1" },
    { productId: product, accountSize: "5000" },
    { productId: product, userId: randomUUID() },
    { productId: product, couponCode: "FREE", amount: "0" },
  ])("rejects unauthorized purchase fields %#", async (body) => {
    expect((await post("/subscriptions", { ...body, acceptCheckoutPolicies: true })).status).toBe(
      400,
    );
    expect(billing.purchase).not.toHaveBeenCalled();
  });
  it("rejects absent session, Admin/Support token, wrong Origin and CSRF", async () => {
    expect(
      (
        await post(
          "/subscriptions",
          { productId: product, acceptCheckoutPolicies: true },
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
          { productId: product, acceptCheckoutPolicies: true },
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
          { productId: product, acceptCheckoutPolicies: true },
          { ...mutationHeaders, origin: "https://attacker.test" },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await post(
          "/subscriptions",
          { productId: product, acceptCheckoutPolicies: true },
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
          { productId: product, acceptCheckoutPolicies: true },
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

/**
 * L-6: the checkout country gate (F-03) and the acceptance record (D-49) must not be skippable. If a
 * module composes the controller without them, the application fails to boot instead of running
 * checkouts with no check and no evidence.
 */
describe("billing controller fails closed without its compliance providers", () => {
  const providers: readonly [name: string, provider: Provider][] = [
    ["RuntimeClients", { provide: RuntimeClients, useValue: clients }],
    ["COMPLIANCE_GATES", { provide: COMPLIANCE_GATES, useValue: gates }],
    ["PolicyService", { provide: PolicyService, useValue: policies }],
  ];
  const always: Provider[] = [
    { provide: WeeklyBillingService, useValue: billing },
    { provide: InitiateBillingPayment, useValue: payment },
    { provide: TraderAuthService, useValue: auth },
  ];

  function composeWithout(omitted: string | null) {
    @Module({
      controllers: [BillingApiController],
      providers: [
        ...always,
        ...providers.filter(([name]) => name !== omitted).map(([, provider]) => provider),
      ],
    })
    class Composition {}
    return Composition;
  }

  it("boots when everything is provided (control)", async () => {
    const app = await NestFactory.create(composeWithout(null), {
      logger: false,
      abortOnError: false,
    });
    await app.close();
  });

  it.each(providers.map(([name]) => name))("refuses to boot without %s", async (omitted) => {
    await expect(
      NestFactory.create(composeWithout(omitted), { logger: false, abortOnError: false }),
    ).rejects.toThrow(/Nest can't resolve dependencies of the BillingApiController/);
  });

  it("injects every constructor parameter explicitly (Vitest emits no decorator metadata)", () => {
    const tokens = Reflect.getMetadata("self:paramtypes", BillingApiController) as
      { index: number; param: unknown }[] | undefined;
    expect(tokens?.map((entry) => entry.index).sort()).toEqual([0, 1, 2, 3, 4, 5]);
    expect(tokens?.map((entry) => entry.param)).toEqual(
      expect.arrayContaining([RuntimeClients, COMPLIANCE_GATES, PolicyService]),
    );
  });
});
