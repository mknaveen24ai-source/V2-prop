import { Module, type INestApplication } from "@nestjs/common";
import { APP_FILTER, NestFactory } from "@nestjs/core";
import { loadApiConfig, type ApiConfig } from "@propfirm/config/server";
import { MockPaymentProvider } from "@propfirm/providers";
import type { SessionPrincipal } from "@propfirm/shared/auth";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { API_PREFIX, configureApiApplication } from "../../../application.js";
import { ApiErrorFilter } from "../../../platform/http/api-error.filter.js";
import { AUTH_COOKIES } from "../../../platform/security/auth-surface.js";
import { TraderAuthService } from "../../auth/trader/index.js";
import {
  GetChallengePaymentStatusUseCase,
  InitiateChallengePaymentUseCase,
  ProcessBtcPayWebhookUseCase,
  type InitiateChallengePaymentInput,
  type PaymentDeliveryInput,
  type PaymentPersistencePort,
} from "../application/index.js";
import { commerceError, type PaymentNetworkPolicy } from "../domain/index.js";
import { BtcPayWebhookController } from "./btcpay-webhook.controller.js";
import { PaymentApiController } from "./payment-api.controller.js";

const USER_A = "36000000-0000-4000-8000-000000000001";
const USER_B = "36000000-0000-4000-8000-000000000002";
const CHECKOUT_A = "36000000-0000-4000-8000-00000000000a";
const CHECKOUT_B = "36000000-0000-4000-8000-00000000000b";
const provider = new MockPaymentProvider();
const deliveries: PaymentDeliveryInput[] = [];

function principal(subjectId: string): SessionPrincipal {
  return Object.freeze({
    subjectId,
    sessionId: `session-${subjectId}`,
    surface: "TRADER",
    role: "TRADER",
    tokenVersion: 1n,
  });
}

const traderAuthDouble = {
  authenticate(token: string): Promise<SessionPrincipal> {
    if (token === "token-a") return Promise.resolve(principal(USER_A));
    if (token === "token-b") return Promise.resolve(principal(USER_B));
    return Promise.reject(new Error("AUTHENTICATION_REQUIRED"));
  },
};

const initiationDouble = {
  execute(input: InitiateChallengePaymentInput) {
    const owner = input.publicCheckoutId === CHECKOUT_A ? USER_A : USER_B;
    if (input.userId !== owner) {
      return Promise.reject(
        commerceError("CHALLENGE_CHECKOUT_NOT_FOUND", "ChallengeCheckout was not found"),
      );
    }
    return Promise.resolve(
      Object.freeze({
        paymentId: `payment-${input.publicCheckoutId}`,
        checkoutId: input.publicCheckoutId,
        status: "AWAITING_PAYMENT",
        asset: input.asset,
        network: input.network,
        checkoutLink: "https://payments.example.test/i/payment",
        expiresAt: null,
      }),
    );
  },
};

const statusDouble = {
  execute(userId: string, publicCheckoutId: string) {
    const owner = publicCheckoutId === CHECKOUT_A ? USER_A : USER_B;
    if (userId !== owner) {
      return Promise.reject(commerceError("PAYMENT_NOT_FOUND", "Payment was not found"));
    }
    return Promise.resolve(
      Object.freeze({
        paymentId: `payment-${publicCheckoutId}`,
        checkoutId: publicCheckoutId,
        status: "AWAITING_PAYMENT",
        asset: "BTC",
        network: "BITCOIN_MAINNET",
        providerStatus: "New",
        checkoutLink: "https://payments.example.test/i/payment",
        expiresAt: null,
      }),
    );
  },
};

const webhookPersistence = {
  recordDelivery(input: PaymentDeliveryInput) {
    deliveries.push(input);
    return Promise.resolve({ id: `event-${deliveries.length}`, processed: false });
  },
  markUnknownDeliveryProcessed() {
    return Promise.resolve();
  },
} as unknown as PaymentPersistencePort;

const paymentPolicy: PaymentNetworkPolicy = {
  expectedStoreId: "mock-store",
  enabledNetworks: ["BTC:BITCOIN_MAINNET"],
  paymentMethodIds: { "BTC:BITCOIN_MAINNET": "BTC-CHAIN" },
};

const webhookUseCase = new ProcessBtcPayWebhookUseCase(
  webhookPersistence,
  provider,
  { execute: () => Promise.reject(new Error("unexpected fulfillment")) } as never,
  paymentPolicy,
  { now: () => new Date("2026-09-12T12:00:00.000Z") },
);

// Vitest's source transform does not emit TypeScript constructor metadata.
Reflect.defineMetadata(
  "design:paramtypes",
  [InitiateChallengePaymentUseCase, GetChallengePaymentStatusUseCase, TraderAuthService],
  PaymentApiController,
);
Reflect.defineMetadata("design:paramtypes", [ProcessBtcPayWebhookUseCase], BtcPayWebhookController);

@Module({
  controllers: [PaymentApiController, BtcPayWebhookController],
  providers: [
    { provide: InitiateChallengePaymentUseCase, useValue: initiationDouble },
    { provide: GetChallengePaymentStatusUseCase, useValue: statusDouble },
    { provide: ProcessBtcPayWebhookUseCase, useValue: webhookUseCase },
    { provide: TraderAuthService, useValue: traderAuthDouble },
    { provide: APP_FILTER, useClass: ApiErrorFilter },
  ],
})
class PaymentHttpTestModule {}

function webhookBody(overrides: Readonly<Record<string, unknown>> = {}): Buffer {
  return Buffer.from(
    JSON.stringify({
      deliveryId: "http-delivery-1",
      originalDeliveryId: null,
      isRedelivery: false,
      type: "InvoiceSettled",
      storeId: "mock-store",
      invoiceId: "unknown-invoice",
      manuallyMarked: false,
      overPaid: false,
      ...overrides,
    }),
  );
}

describe("Day 36 payment HTTP/API boundaries", () => {
  let app: INestApplication;
  let origin: string;
  let config: ApiConfig;
  const csrf = "payment-http-csrf-proof-0123456789abcdef";
  const originalEnvironment = {
    APP_ENV: process.env["APP_ENV"],
    NODE_ENV: process.env["NODE_ENV"],
    DATABASE_URL: process.env["DATABASE_URL"],
    REDIS_URL: process.env["REDIS_URL"],
  };

  beforeAll(async () => {
    process.env["APP_ENV"] = "test";
    process.env["NODE_ENV"] = "test";
    process.env["DATABASE_URL"] = "postgresql://test:test@127.0.0.1:5432/payment_http_test";
    process.env["REDIS_URL"] = "redis://127.0.0.1:6379/15";
    config = loadApiConfig();
    app = await NestFactory.create(PaymentHttpTestModule, {
      abortOnError: false,
      logger: false,
      rawBody: true,
    });
    configureApiApplication(app, config);
    await app.listen(0, "127.0.0.1");
    origin = await app.getUrl();
  });

  beforeEach(() => {
    deliveries.length = 0;
  });

  afterAll(async () => {
    if (app !== undefined) await app.close();
    for (const [key, value] of Object.entries(originalEnvironment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  function traderCookies(token: string): string {
    return `${AUTH_COOKIES.TRADER.access}=${token}; ${config.cookies.csrfCookieName}=${csrf}`;
  }

  async function initiate(checkoutId: string, token = "token-a", includeCsrf = true) {
    return fetch(`${origin}/${API_PREFIX}/challenge-checkouts/${checkoutId}/payments`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: traderCookies(token),
        "idempotency-key": "payment-http-idempotency",
        ...(includeCsrf ? { origin: "http://localhost:3000", "x-csrf-token": csrf } : {}),
      },
      body: JSON.stringify({ asset: "BTC", network: "BITCOIN_MAINNET" }),
    });
  }

  it("accepts an exact valid raw-body signature without trader JWT or CSRF", async () => {
    const body = webhookBody();
    const response = await fetch(`${origin}/${API_PREFIX}/webhooks/payments/btcpay`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "btcpay-sig": provider.signature(body),
      },
      body: body.toString("utf8"),
    });
    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toEqual({ received: true });
    expect(deliveries).toHaveLength(1);
  });

  it.each([
    ["invalid", `sha256=${"0".repeat(64)}`],
    ["missing", undefined],
    ["malformed", "sha256=invalid"],
  ])("rejects an %s webhook signature", async (_case, signature) => {
    const body = webhookBody();
    const response = await fetch(`${origin}/${API_PREFIX}/webhooks/payments/btcpay`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(signature === undefined ? {} : { "btcpay-sig": signature }),
      },
      body: body.toString("utf8"),
    });
    expect(response.status).not.toBe(201);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "PAYMENT_WEBHOOK_INVALID" },
    });
    expect(deliveries).toHaveLength(0);
  });

  it("invalidates the signature when JSON whitespace bytes change", async () => {
    const compact = webhookBody();
    const spaced = Buffer.from(JSON.stringify(JSON.parse(compact.toString("utf8")), null, 2));
    const response = await fetch(`${origin}/${API_PREFIX}/webhooks/payments/btcpay`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "btcpay-sig": provider.signature(compact),
      },
      body: spaced.toString("utf8"),
    });
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "PAYMENT_WEBHOOK_INVALID" },
    });
    expect(deliveries).toHaveLength(0);
  });

  it("rejects oversized webhooks before signature or durable processing", async () => {
    const body = webhookBody({ padding: "x".repeat(66_000) });
    const response = await fetch(`${origin}/${API_PREFIX}/webhooks/payments/btcpay`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "btcpay-sig": provider.signature(body),
      },
      body: body.toString("utf8"),
    });
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "PAYMENT_WEBHOOK_TOO_LARGE" },
    });
    expect(deliveries).toHaveLength(0);
  });

  it("rejects a correctly signed webhook for the wrong store", async () => {
    const body = webhookBody({ storeId: "other-store" });
    const response = await fetch(`${origin}/${API_PREFIX}/webhooks/payments/btcpay`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "btcpay-sig": provider.signature(body),
      },
      body: body.toString("utf8"),
    });
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "PAYMENT_WEBHOOK_WRONG_STORE" },
    });
    expect(deliveries).toHaveLength(0);
  });

  it("keeps ordinary JSON parsing and requires trader auth plus CSRF for initiation", async () => {
    const parsed = await initiate(CHECKOUT_A);
    expect(parsed.status).toBe(201);
    await expect(parsed.json()).resolves.toMatchObject({
      data: { checkoutId: CHECKOUT_A, asset: "BTC", network: "BITCOIN_MAINNET" },
    });

    const noCsrf = await initiate(CHECKOUT_A, "token-a", false);
    expect(noCsrf.status).toBe(403);
    await expect(noCsrf.json()).resolves.toMatchObject({
      error: { code: "ORIGIN_NOT_ALLOWED" },
    });

    const noAuth = await fetch(
      `${origin}/${API_PREFIX}/challenge-checkouts/${CHECKOUT_A}/payments`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost:3000",
          cookie: `${config.cookies.csrfCookieName}=${csrf}`,
          "x-csrf-token": csrf,
          "idempotency-key": "payment-http-no-auth",
        },
        body: JSON.stringify({ asset: "BTC", network: "BITCOIN_MAINNET" }),
      },
    );
    expect(noAuth.status).toBe(401);
    await expect(noAuth.json()).resolves.toMatchObject({
      error: { code: "AUTHENTICATION_REQUIRED" },
    });
  });

  it("enforces payment ownership for both initiation and status", async () => {
    const foreignInitiation = await initiate(CHECKOUT_B, "token-a");
    expect(foreignInitiation.status).toBe(404);
    await expect(foreignInitiation.json()).resolves.toMatchObject({
      error: { code: "CHALLENGE_CHECKOUT_NOT_FOUND" },
    });

    const foreignStatus = await fetch(
      `${origin}/${API_PREFIX}/challenge-checkouts/${CHECKOUT_B}/payment`,
      { headers: { cookie: traderCookies("token-a") } },
    );
    expect(foreignStatus.status).toBe(404);
    await expect(foreignStatus.json()).resolves.toMatchObject({
      error: { code: "PAYMENT_NOT_FOUND" },
    });
  });
});
