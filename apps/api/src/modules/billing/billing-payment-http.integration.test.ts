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
import { BillingPaymentController } from "./billing-payment.controller.js";
import { InitiateBillingPayment } from "./initiate-billing-payment.js";

/**
 * HTTP trust boundaries of the two payment routes every billing obligation shares
 * (`POST /billing/obligations/:id/payments`, `GET /billing/payments/:id`). Phase 10 replaces the
 * retired legacy controller's HTTP suite with this one: the invoice creation, country re-check (F-03),
 * session, Origin/CSRF, idempotency-key and ownership boundaries that survive the cutover. The
 * purchase and renewal boundaries are covered by `rolling-billing-http.integration.test.ts`.
 */
const user = randomUUID(),
  obligation = randomUUID();
const clients = {
  database: { marker: "database" },
  connect: vi.fn(() => Promise.resolve()),
  redis: { eval: vi.fn(() => Promise.resolve([1, 60])) },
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
// F-03 collaborator: the real service is covered by its own integration tests.
const gates = {
  assertCheckoutAllowed: vi.fn<(...args: unknown[]) => Promise<void>>(() => Promise.resolve()),
};
@Module({
  controllers: [BillingPaymentController],
  providers: [
    { provide: RuntimeClients, useValue: clients },
    { provide: COMPLIANCE_GATES, useValue: gates },
    { provide: InitiateBillingPayment, useValue: payment },
    { provide: TraderAuthService, useValue: auth },
  ],
})
class BillingPaymentHttpFixture {}
describe("billing payment HTTP trust boundaries", () => {
  let app: INestApplication, url: string;
  const config = loadApiConfig();
  const csrf = "cccccccccccccccccccccccccccccccc";
  const cookie = `${AUTH_COOKIES.TRADER.access}=trader-valid; ${config.cookies.csrfCookieName}=${csrf}`;
  const mutationHeaders = {
    "content-type": "application/json",
    cookie,
    origin: config.corsAllowedOrigins[0]!,
    "x-csrf-token": csrf,
    "idempotency-key": "billing-http-key",
  };
  beforeAll(async () => {
    app = await NestFactory.create(BillingPaymentHttpFixture, {
      logger: false,
      abortOnError: false,
    });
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
  it("creates an invoice for the session owner with the key and no client price or settlement fields", async () => {
    expect((await post(`/obligations/${obligation}/payments`, {})).status).toBe(201);
    expect(payment.execute).toHaveBeenCalledWith({
      userId: user,
      obligationId: obligation,
      idempotencyKey: "billing-http-key",
    });
    // S-07: the invoice consumes the authenticated trader's checkout window first.
    expect(auth.rateLimitRequest).toHaveBeenCalledWith("checkout", expect.any(String), user);
    payment.execute.mockClear();
    expect(
      (await post(`/obligations/${obligation}/payments`, { status: "CONFIRMED", price: 1 })).status,
    ).toBe(400);
    expect(payment.execute).not.toHaveBeenCalled();
  });
  it("F-03: paying an obligation re-checks the country (403 and no invoice)", async () => {
    expect((await post(`/obligations/${obligation}/payments`, {})).status).toBe(201);
    expect(gates.assertCheckoutAllowed).toHaveBeenCalledWith(clients.database, {
      userId: user,
      ip: expect.any(String) as string,
    });
    gates.assertCheckoutAllowed.mockRejectedValueOnce(jurisdictionRestricted(["PROFILE"]));
    payment.execute.mockClear();
    const refused = await post(`/obligations/${obligation}/payments`, {});
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ error: { code: "JURISDICTION_RESTRICTED" } });
    expect(payment.execute).not.toHaveBeenCalled();
  });
  it("rejects absent session, Admin/Support token, wrong Origin and CSRF", async () => {
    const path = `/obligations/${obligation}/payments`;
    expect(
      (
        await post(
          path,
          {},
          { ...mutationHeaders, cookie: `${config.cookies.csrfCookieName}=${csrf}` },
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await post(
          path,
          {},
          {
            ...mutationHeaders,
            cookie: `${AUTH_COOKIES.TRADER.access}=admin-token; ${config.cookies.csrfCookieName}=${csrf}`,
          },
        )
      ).status,
    ).toBe(401);
    expect(
      (await post(path, {}, { ...mutationHeaders, origin: "https://attacker.test" })).status,
    ).toBe(403);
    expect((await post(path, {}, { ...mutationHeaders, "x-csrf-token": "wrong" })).status).toBe(
      403,
    );
    expect(payment.execute).not.toHaveBeenCalled();
  });
  it("requires a bounded idempotency key", async () => {
    expect(
      (
        await post(
          `/obligations/${obligation}/payments`,
          {},
          { ...mutationHeaders, "idempotency-key": "" },
        )
      ).status,
    ).toBe(400);
    expect(payment.execute).not.toHaveBeenCalled();
  });
  it("rejects a malformed obligation id before any lookup", async () => {
    expect((await post("/obligations/not-a-uuid/payments", {})).status).toBe(400);
    expect(payment.execute).not.toHaveBeenCalled();
  });
  it("authenticates payment reads and scopes them to the trader", async () => {
    expect((await fetch(`${url}/api/v1/billing/payments/${obligation}`)).status).toBe(401);
    expect(
      (await fetch(`${url}/api/v1/billing/payments/${obligation}`, { headers: { cookie } })).status,
    ).toBe(200);
    expect(payment.status).toHaveBeenCalledWith(user, obligation);
  });
  it("registers none of the retired legacy billing routes", async () => {
    const subscription = randomUUID();
    for (const [method, path] of [
      ["POST", "/coupons/preview"],
      ["POST", `/subscriptions/${subscription}/obligations`],
      ["GET", `/subscriptions/${subscription}/eligibility`],
      ["POST", "/subscriptions"],
    ] as const) {
      const response = await fetch(`${url}/api/v1/billing${path}`, {
        method,
        headers: mutationHeaders,
        ...(method === "POST" ? { body: JSON.stringify({}) } : {}),
      });
      expect(response.status, `${method} ${path}`).toBe(404);
    }
    expect(payment.execute).not.toHaveBeenCalled();
  });
});

/**
 * L-6: the checkout country gate (F-03) must not be skippable. If a module composes the controller
 * without it, the application fails to boot instead of running payments with no check.
 */
describe("billing payment controller fails closed without its compliance providers", () => {
  const providers: readonly [name: string, provider: Provider][] = [
    ["RuntimeClients", { provide: RuntimeClients, useValue: clients }],
    ["COMPLIANCE_GATES", { provide: COMPLIANCE_GATES, useValue: gates }],
  ];
  const always: Provider[] = [
    { provide: InitiateBillingPayment, useValue: payment },
    { provide: TraderAuthService, useValue: auth },
  ];

  function composeWithout(omitted: string | null) {
    @Module({
      controllers: [BillingPaymentController],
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
    ).rejects.toThrow(/Nest can't resolve dependencies of the BillingPaymentController/);
  });

  it("injects every constructor parameter explicitly (Vitest emits no decorator metadata)", () => {
    const tokens = Reflect.getMetadata("self:paramtypes", BillingPaymentController) as
      { index: number; param: unknown }[] | undefined;
    expect(tokens?.map((entry) => entry.index).sort()).toEqual([0, 1, 2, 3]);
    expect(tokens?.map((entry) => entry.param)).toEqual(
      expect.arrayContaining([RuntimeClients, COMPLIANCE_GATES]),
    );
  });
});
