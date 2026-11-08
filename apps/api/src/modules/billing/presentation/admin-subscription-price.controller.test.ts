import "reflect-metadata";
import { Module, type INestApplication } from "@nestjs/common";
import { MODULE_METADATA } from "@nestjs/common/constants.js";
import { NestFactory } from "@nestjs/core";
import {
  subscriptionPriceHistorySchema,
  subscriptionPriceListSchema,
} from "@propfirm/contracts/admin-operations";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiErrorFilter } from "../../../platform/http/api-error.filter.js";
import { AdminAuthService } from "../../auth/admin/index.js";
import { AdminSubscriptionPricePublisher } from "../admin-subscription-price-publisher.js";
import { AdminSubscriptionPriceModule } from "../admin-subscription-price.module.js";
import { SubscriptionPriceService } from "../subscription-price-service.js";
import {
  AdminSubscriptionPriceController,
  SUBSCRIPTION_PRICE_PUBLICATION_POLICY,
} from "./admin-subscription-price.controller.js";

vi.mock("@propfirm/config/server", () => ({
  loadApiConfig: () => ({
    corsAllowedOrigins: ["http://localhost:3001"],
    cookies: { csrfCookieName: "pf_csrf" },
  }),
}));

const adminId = "82000000-0000-4000-8000-000000000002";
const csrf = "b".repeat(32);
const principal = { subjectId: adminId, surface: "ADMIN", role: "ADMIN" };
const prices = { listEffective: vi.fn(), history: vi.fn() };
const publisher = { publish: vi.fn() };
const auth = { authenticate: vi.fn(), authorize: vi.fn(), consumeReauthProof: vi.fn() };
const policy = { publicationAuthorized: false };
Reflect.defineMetadata(
  "design:paramtypes",
  [SubscriptionPriceService, AdminSubscriptionPricePublisher, AdminAuthService, Object],
  AdminSubscriptionPriceController,
);
@Module({
  controllers: [AdminSubscriptionPriceController],
  providers: [
    { provide: SubscriptionPriceService, useValue: prices },
    { provide: AdminSubscriptionPricePublisher, useValue: publisher },
    { provide: AdminAuthService, useValue: auth },
    { provide: SUBSCRIPTION_PRICE_PUBLICATION_POLICY, useValue: policy },
  ],
})
class TestModule {}

const SIZES = [
  "10000.00000000",
  "25000.00000000",
  "50000.00000000",
  "100000.00000000",
  "200000.00000000",
];
const price = (plan: "ONE_STEP" | "TWO_STEP", accountSize: string) => ({
  id: "82000000-0000-4000-8000-0000000000aa",
  plan,
  accountSize,
  version: 1,
  unitPrice: "14.99000000",
  effectiveFrom: new Date("2026-11-03T12:00:00.000Z"),
  reason: "Founder-approved catalog",
});
const headers = {
  cookie: `pf_admin_access=token; pf_csrf=${csrf}`,
  origin: "http://localhost:3001",
  "x-csrf-token": csrf,
  "content-type": "application/json",
};
const body = {
  plan: "ONE_STEP",
  size: "10000.00000000",
  unitPrice: "15.99",
  reason: "Approved price change",
  expectedVersion: 1,
};

describe("Admin subscription price controller (staged, design 4.6)", () => {
  let app: INestApplication;
  let base: string;
  beforeAll(async () => {
    app = await NestFactory.create(TestModule, { logger: false });
    app.setGlobalPrefix("api/v1");
    app.useGlobalFilters(new ApiErrorFilter());
    await app.listen(0, "127.0.0.1");
    base = await app.getUrl();
  });
  afterAll(async () => {
    await app?.close();
  });
  beforeEach(() => {
    vi.resetAllMocks();
    policy.publicationAuthorized = false;
    auth.authenticate.mockResolvedValue(principal);
    auth.authorize.mockResolvedValue(undefined);
    auth.consumeReauthProof.mockResolvedValue(undefined);
    prices.listEffective.mockResolvedValue(
      (["ONE_STEP", "TWO_STEP"] as const).flatMap((plan) => SIZES.map((size) => price(plan, size))),
    );
    prices.history.mockResolvedValue([
      { ...price("ONE_STEP", SIZES[0]!), version: 2, status: "PUBLISHED" },
      { ...price("ONE_STEP", SIZES[0]!), status: "RETIRED" },
    ]);
    publisher.publish.mockResolvedValue({
      result: { ...price("ONE_STEP", SIZES[0]!), effectiveFrom: "2026-11-03T12:00:00.000Z" },
      replayed: false,
    });
  });
  const get = (path: string, requestHeaders: Record<string, string> = headers) =>
    fetch(`${base}/api/v1/admin/billing/prices${path}`, { headers: requestHeaders });
  const post = (
    payload: unknown = body,
    requestHeaders: Record<string, string> = {
      ...headers,
      "idempotency-key": "price-key-0001",
      "x-admin-reauth-proof": "proof",
    },
  ) =>
    fetch(`${base}/api/v1/admin/billing/prices`, {
      method: "POST",
      headers: requestHeaders,
      body: JSON.stringify(payload),
    });

  it("requires PRODUCTS_READ and returns exactly the ten contract-valid prices", async () => {
    expect((await get("", {})).status).toBe(401);
    const response = await get("");
    expect(response.status).toBe(200);
    expect(auth.authorize).toHaveBeenCalledWith(principal, "PRODUCTS_READ");
    const json = (await response.json()) as { data: unknown };
    expect(subscriptionPriceListSchema.safeParse(json.data).success).toBe(true);
  });
  it("history is newest first, contract-valid and validates its path", async () => {
    const response = await get(`/ONE_STEP/${SIZES[0]}/history`);
    expect(response.status).toBe(200);
    expect(
      subscriptionPriceHistorySchema.safeParse(((await response.json()) as { data: unknown }).data)
        .success,
    ).toBe(true);
    expect(prices.history).toHaveBeenCalledWith("ONE_STEP", SIZES[0]);
    expect((await get("/THREE_STEP/10000.00000000/history")).status).toBe(400);
    expect((await get("/ONE_STEP/10000/history")).status).toBe(400);
  });
  it("denies a reader publication and an unauthenticated caller", async () => {
    auth.authorize.mockRejectedValue(
      Object.assign(new Error("Denied"), { code: "ADMIN_PERMISSION_DENIED" }),
    );
    expect((await post()).status).toBe(403);
    expect(auth.authorize).toHaveBeenCalledWith(principal, "PRODUCTS_MANAGE");
    expect((await post(body, { ...headers, cookie: `pf_csrf=${csrf}` })).status).toBe(401);
    expect(publisher.publish).not.toHaveBeenCalled();
  });
  it.each([undefined, "invalid"])("rejects missing or invalid CSRF %s", async (token) => {
    const value: Record<string, string> = { ...headers, "idempotency-key": "price-key-0001" };
    delete value["x-csrf-token"];
    if (token) value["x-csrf-token"] = token;
    expect((await post(body, value)).status).toBe(403);
    expect(publisher.publish).not.toHaveBeenCalled();
  });
  it("is gated: no separately approved policy means 409 and no proof is consumed", async () => {
    const response = await post();
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      "BILLING_PRICE_PUBLICATION_NOT_AUTHORIZED",
    );
    expect(auth.consumeReauthProof).not.toHaveBeenCalled();
    expect(publisher.publish).not.toHaveBeenCalled();
  });
  it("when authorized needs an Idempotency-Key and a SUBSCRIPTION_PRICE_PUBLISH proof", async () => {
    policy.publicationAuthorized = true;
    expect((await post(body, { ...headers, "x-admin-reauth-proof": "proof" })).status).toBe(400);
    expect((await post(body, { ...headers, "idempotency-key": "price-key-0001" })).status).toBe(
      401,
    );
    const response = await post();
    expect(response.status).toBe(201);
    expect(auth.consumeReauthProof).toHaveBeenCalledWith(
      "proof",
      principal,
      "SUBSCRIPTION_PRICE_PUBLISH",
    );
    expect(publisher.publish).toHaveBeenCalledWith(
      body,
      "price-key-0001",
      expect.objectContaining({ adminId }),
    );
  });
  it.each([
    { ...body, unitPrice: 15.99 },
    { ...body, unitPrice: "15.123456789" },
    { ...body, unitPrice: "-1.00" },
    { ...body, plan: "THREE_STEP" },
    { ...body, size: "10000" },
    { ...body, reason: "x" },
    { ...body, expectedVersion: "1" },
    { ...body, version: 3 },
  ])("rejects an invalid or non-strict publication body %#", async (payload) => {
    policy.publicationAuthorized = true;
    expect((await post(payload)).status).toBe(400);
    expect(publisher.publish).not.toHaveBeenCalled();
  });
  it("maps a stale expected version to a conflict", async () => {
    policy.publicationAuthorized = true;
    publisher.publish.mockRejectedValue(
      Object.assign(new Error("PRICE_VERSION_CONFLICT"), {
        code: "PRICE_VERSION_CONFLICT",
        name: "SubscriptionPriceError",
      }),
    );
    const response = await post();
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      "BILLING_PRICE_VERSION_CONFLICT",
    );
  });
  it("the staged module ships with publication unauthorized and without the rolling sale module", () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      AdminSubscriptionPriceModule,
    ) as { provide?: unknown; useValue?: unknown }[];
    expect(
      providers.find((provider) => provider.provide === SUBSCRIPTION_PRICE_PUBLICATION_POLICY)
        ?.useValue,
    ).toEqual({ publicationAuthorized: false });
    expect(Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, AdminSubscriptionPriceModule)).toEqual([
      AdminSubscriptionPriceController,
    ]);
  });
});
