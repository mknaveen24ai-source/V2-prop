/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- HTTP response bodies are inspected as loose JSON */
/**
 * Rolling billing HTTP surface on a real PostgreSQL schema and Redis (design 4.4, 4.6, 6, 7.1).
 *
 * `RollingBillingModule` is not registered by the application (`RBS-INERT-1`), so the controllers
 * run in their own hosts. Trader routes keep the legacy trust boundaries with the issuing service
 * mocked (its behavior is `rolling-billing.integration.test.ts`); the quote reads the real catalog,
 * discount and attribution tables. Admin routes run behind the real `AdminAuthService`, the real
 * audit interceptor and `ApiErrorFilter`. Nothing here sends funds or calls a payment provider.
 */
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import {
  Global,
  Module,
  type INestApplication,
  type MiddlewareConsumer,
  type NestModule,
} from "@nestjs/common";
import { APP_INTERCEPTOR, NestFactory } from "@nestjs/core";
import { loadApiConfig } from "@propfirm/config/server";
import { withTransaction } from "@propfirm/database";
import { setDatabaseRiskClock, type IsolatedTestDatabase } from "@propfirm/database/test-utils";
import { generate, generateSecret } from "otplib";
import { createClient } from "redis";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AdminAuditInterceptor } from "../../platform/audit/admin-audit.interceptor.js";
import { ApiErrorFilter } from "../../platform/http/api-error.filter.js";
import { RequestIdMiddleware } from "../../platform/http/request-id.middleware.js";
import { classifyRoute, routeKeyOf } from "../../platform/http/authority-route-classification.js";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { AUTH_COOKIES } from "../../platform/security/auth-surface.js";
import {
  AffiliateAttributionError,
  AffiliateAttributionService,
} from "../affiliates/affiliate-attribution-service.js";
import { AffiliateDiscountService } from "../affiliates/affiliate-discount-service.js";
import { AffiliatePricingService } from "../affiliates/affiliate-pricing-service.js";
import {
  openFactoryDatabase,
  seedAdmin,
  seedAffiliate,
  seedRollingObligation,
  seedUser,
  type SeededAffiliate,
} from "../affiliates/affiliate-test-fixtures.js";
import { AdminAuthService, type AdminReauthScope } from "../auth/admin/index.js";
import { encryptTotpSecret, hashPassword } from "../auth/shared/index.js";
import { TraderAuthService } from "../auth/trader/index.js";
import { jurisdictionRestricted } from "../compliance/domain/index.js";
import { COMPLIANCE_GATES } from "../compliance/infrastructure/index.js";
import { CouponService } from "../coupons/coupon-service.js";
import { PolicyService } from "../policies/application/index.js";
import { RollingBillingError } from "./billing-port.js";
import {
  AdminRollingBillingController,
  AdminRollingCouponController,
  RollingBillingController,
} from "./rolling-billing.controller.js";
import { RollingBillingService } from "./rolling-billing-service.js";

const PASSWORD = "correct horse battery staple";
const T0 = new Date("2026-11-03T12:00:00.000Z");
const FROM = "2026-01-01T00:00:00.000Z";

const trader = randomUUID();
const obligationView = {
  subscriptionId: randomUUID(),
  obligationId: randomUUID(),
  purpose: "SUBSCRIPTION_PURCHASE",
  purchasedWeeks: 2,
  amount: "29.98000000",
};

describe("rolling billing HTTP surface", () => {
  let db: IsolatedTestDatabase;
  let app: INestApplication;
  let origin: string;
  let auth: AdminAuthService;
  let superAdmin: Seeded;
  let manager: Seeded;
  let nobody: Seeded;
  let weeklyProduct: { id: string; size: string };
  const config = loadApiConfig();
  const redis = createClient({ url: config.redis.url });
  const csrf = "c".repeat(32);

  interface Seeded {
    readonly adminId: string;
    readonly token: string;
    readonly secret: string;
    readonly principal: Awaited<ReturnType<AdminAuthService["authenticate"]>>;
  }

  // Trader-side mocks: the issuing service and the trader session, never a payment provider.
  const billing = {
    issue: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
    recordAttribution: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
    releaseHeldReceipt: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  };
  const traderAuth = {
    authenticate: vi.fn((token: string) =>
      token === "trader-valid"
        ? Promise.resolve({ subjectId: trader, sessionId: randomUUID() })
        : Promise.reject(new Error("AUTHENTICATION_REQUIRED")),
    ),
    rateLimitRequest: vi.fn<(...args: unknown[]) => Promise<void>>(() => Promise.resolve()),
  };
  const gates = {
    assertCheckoutAllowed: vi.fn<(...args: unknown[]) => Promise<void>>(() => Promise.resolve()),
  };
  const policies = {
    recordCheckoutAcceptances: vi.fn<(...args: unknown[]) => Promise<void>>(() =>
      Promise.resolve(),
    ),
  };
  const rate = { count: 1 };

  async function seed(role: "ADMIN" | "SUPER_ADMIN", permissions: readonly string[]) {
    const adminId = randomUUID();
    const email = `${adminId}@rolling-http.example.test`;
    const secret = generateSecret();
    await db.client.query(
      `INSERT INTO admin_identities
         (id,email_normalized,email_original,display_name,role,status,token_version,
          two_factor_enabled,totp_secret_encrypted,created_at,updated_at,version)
       VALUES ($1,$2,$2,'Rolling HTTP Admin',$3,'ACTIVE',1,true,$4,$5,$5,0)`,
      [adminId, email, role, encryptTotpSecret(secret, config.auth.admin.totpEncryptionKey), T0],
    );
    await db.client.query(
      `INSERT INTO admin_credentials (admin_id,password_hash,password_changed_at,created_at,updated_at)
       VALUES ($1,$2,$3,$3,$3)`,
      [adminId, await hashPassword(PASSWORD, config.auth.argon2), T0],
    );
    for (const permission of permissions)
      await db.client.query(
        `INSERT INTO admin_permissions(admin_id,permission_key,granted_at,granted_by_admin_id)
         VALUES ($1,$2,$3,$4)`,
        [adminId, permission, T0, superAdmin?.adminId ?? adminId],
      );
    const challenge = await auth.login({ email, password: PASSWORD });
    const session = await auth.verifySecondFactor(challenge.preauthCredential, {
      code: await generate({ secret }),
    });
    return {
      adminId,
      token: session.accessToken,
      secret,
      principal: await auth.authenticate(session.accessToken),
    } satisfies Seeded;
  }

  async function proof(who: Seeded, scope: AdminReauthScope): Promise<string> {
    return (
      await auth.reauthenticate(who.principal, {
        password: PASSWORD,
        totpCode: await generate({ secret: who.secret }),
        scope,
      })
    ).proof;
  }

  async function admin(
    method: "POST" | "GET" | "PATCH",
    path: string,
    options: { who: Seeded; body?: unknown; key?: string; proof?: string; csrfHeader?: boolean },
  ) {
    const requestId = `rolling-http-${randomUUID()}`;
    const headers: Record<string, string> = {
      "content-type": "application/json",
      origin: config.corsAllowedOrigins[0]!,
      "x-request-id": requestId,
      cookie: `${AUTH_COOKIES.ADMIN.access}=${options.who.token}; ${config.cookies.csrfCookieName}=${csrf}`,
    };
    if (options.csrfHeader !== false) headers["x-csrf-token"] = csrf;
    if (options.key !== undefined) headers["idempotency-key"] = options.key;
    if (options.proof !== undefined) headers["x-admin-reauth-proof"] = options.proof;
    const response = await fetch(`${origin}/api/v1/admin/${path}`, {
      method,
      headers,
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    });
    return { status: response.status, body: (await response.json()) as any, requestId };
  }

  const traderCookie = `${AUTH_COOKIES.TRADER.access}=trader-valid; ${config.cookies.csrfCookieName}=${csrf}`;
  async function billingCall(
    method: "POST",
    path: string,
    body: unknown,
    extra: Record<string, string | null> = {},
  ) {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      cookie: traderCookie,
      origin: config.corsAllowedOrigins[0]!,
      "x-csrf-token": csrf,
      "idempotency-key": "rolling-http-key",
    };
    for (const [name, value] of Object.entries(extra)) {
      if (value === null) delete headers[name];
      else headers[name] = value;
    }
    const response = await fetch(`${origin}/api/v1/billing/${path}`, {
      method,
      headers,
      body: JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as any };
  }

  async function auditRows(requestId: string) {
    return (
      await db.client.query<{ id: string; action: string; actor_id: string; after: any }>(
        `SELECT id,action,actor_id,after FROM admin_audit_events WHERE request_id=$1 ORDER BY occurred_at,id`,
        [requestId],
      )
    ).rows;
  }

  beforeAll(async () => {
    db = await openFactoryDatabase();
    await setDatabaseRiskClock(db, T0);
    await redis.connect();
    const clients = {
      database: db.client,
      readinessDatabase: db.client,
      // The trader rate gate reads `redis.eval`; the admin gate and reauth proofs use the real client.
      redis: new Proxy(redis, {
        get(target, property, receiver) {
          if (property === "eval")
            return (...args: unknown[]) =>
              rate.count > 1
                ? Promise.resolve([rate.count, 60])
                : (target.eval as (...a: unknown[]) => Promise<unknown>)(...args);
          return Reflect.get(target, property, receiver) as unknown;
        },
      }),
      connect: () => Promise.resolve(),
      onApplicationShutdown: () => Promise.resolve(),
    } as unknown as RuntimeClients;

    @Global()
    @Module({
      providers: [
        { provide: RuntimeClients, useValue: clients },
        { provide: APP_INTERCEPTOR, useClass: AdminAuditInterceptor },
      ],
      exports: [RuntimeClients],
    })
    class ClientsFixture {}

    // The real AdminAuthService is built by hand (as the audit trail test does); trader auth is a mock.
    const adminAuth = new AdminAuthService(clients);
    auth = adminAuth;

    @Module({
      imports: [ClientsFixture],
      controllers: [
        RollingBillingController,
        AdminRollingBillingController,
        AdminRollingCouponController,
      ],
      providers: [
        { provide: RollingBillingService, useValue: billing },
        {
          provide: AffiliatePricingService,
          useFactory: () => new AffiliatePricingService(db.client),
        },
        { provide: CouponService, useFactory: () => new CouponService(db.client) },
        { provide: AdminAuthService, useValue: adminAuth },
        { provide: TraderAuthService, useValue: traderAuth },
        { provide: COMPLIANCE_GATES, useValue: gates },
        { provide: PolicyService, useValue: policies },
      ],
    })
    class RollingHttpHost implements NestModule {
      configure(consumer: MiddlewareConsumer): void {
        consumer.apply(RequestIdMiddleware).forRoutes("*");
      }
    }

    app = await NestFactory.create(RollingHttpHost, { logger: false, abortOnError: false });
    app.setGlobalPrefix("api/v1");
    app.useGlobalFilters(new ApiErrorFilter());
    await app.listen(0, "127.0.0.1");
    origin = await app.getUrl();

    superAdmin = await seed("SUPER_ADMIN", []);
    manager = await seed("ADMIN", ["PAYMENTS_REVIEW", "PRODUCTS_MANAGE"]);
    nobody = await seed("ADMIN", []);
    const product = (
      await db.client.query<{ id: string; size: string }>(
        `SELECT p.id, p.account_size::text AS size FROM challenge_products p
           JOIN challenge_models m ON m.id=p.model_id
          WHERE p.status='ACTIVE' AND m.status='ACTIVE' AND p.billing_kind='WEEKLY'
            AND p.challenge_type='ONE_STEP' ORDER BY p.account_size LIMIT 1`,
        [],
      )
    ).rows[0];
    expect(product).toBeDefined();
    weeklyProduct = {
      id: product!.id,
      size: product!.size.replace(/\.0+$/, ""),
    };
  }, 120_000);

  afterAll(async () => {
    if (app !== undefined) await app.close();
    if (redis.isOpen) await redis.quit();
    await db?.close();
    await db?.destroy();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    rate.count = 1;
    billing.issue.mockResolvedValue({ outcome: "ISSUED", obligation: obligationView });
  });

  // ------------------------------------------------------------------ trader purchase

  describe("purchase and renewal", () => {
    const purchase = {
      productId: randomUUID(),
      weeks: 2,
      acceptCheckoutPolicies: true,
    };

    it("applies the checkout gates in order and never reaches the service when one fails", async () => {
      expect((await billingCall("POST", "subscriptions", purchase, { cookie: "" })).status).toBe(
        403,
      );
      expect(
        (
          await billingCall("POST", "subscriptions", purchase, {
            cookie: `${config.cookies.csrfCookieName}=${csrf}`,
          })
        ).status,
      ).toBe(401);
      const noKey = await billingCall("POST", "subscriptions", purchase, {
        "idempotency-key": null,
      });
      expect(noKey.status).toBe(400);
      expect(noKey.body.error.code).toBe("IDEMPOTENCY_KEY_REQUIRED");
      const noAcceptance = await billingCall("POST", "subscriptions", {
        ...purchase,
        acceptCheckoutPolicies: false,
      });
      expect(noAcceptance.body.error.code).toBe("POLICY_CHECKOUT_ACCEPTANCE_REQUIRED");
      gates.assertCheckoutAllowed.mockRejectedValueOnce(jurisdictionRestricted(["DECLARED"]));
      const blocked = await billingCall("POST", "subscriptions", purchase);
      expect(blocked.status).toBe(403);
      expect(policies.recordCheckoutAcceptances).not.toHaveBeenCalled();
      expect(billing.issue).not.toHaveBeenCalled();
    });

    it("rejects client-supplied prices, plan, size, owner and unknown fields at validation", async () => {
      for (const extra of [
        { amount: "0.01000000" },
        { unitPrice: "1.00000000" },
        { plan: "TWO_STEP" },
        { size: "100000" },
        { userId: randomUUID() },
        { discountAmount: "5.00000000" },
        { affiliateId: randomUUID() },
      ]) {
        const reply = await billingCall("POST", "subscriptions", { ...purchase, ...extra });
        expect(reply.status).toBe(400);
        expect(reply.body.error.code).toBe("VALIDATION_FAILED");
      }
      for (const bad of [
        { weeks: 0 },
        { weeks: 1.5 },
        { weeks: "2" },
        { expectedNetAmount: "29.98" },
      ]) {
        expect((await billingCall("POST", "subscriptions", { ...purchase, ...bad })).status).toBe(
          400,
        );
      }
      expect(billing.issue).not.toHaveBeenCalled();
    });

    it("passes the server-side owner, the key and the confirmed net to the issuing service", async () => {
      const reply = await billingCall("POST", "subscriptions", {
        ...purchase,
        affiliateCode: "PARTNER1",
        expectedNetAmount: "29.98000000",
      });
      expect(reply.status).toBe(201);
      expect(reply.body.data).toEqual(obligationView);
      expect(billing.issue).toHaveBeenCalledWith({
        userId: trader,
        kind: "PURCHASE",
        productId: purchase.productId,
        weeks: 2,
        idempotencyKey: "rolling-http-key",
        affiliateCode: "PARTNER1",
        expectedNetAmount: "29.98000000",
      });
      expect(traderAuth.rateLimitRequest).toHaveBeenCalledWith(
        "checkout",
        expect.any(String),
        trader,
      );
      expect(policies.recordCheckoutAcceptances).toHaveBeenCalledWith(
        trader,
        true,
        expect.anything(),
      );
    });

    it("rate limits coupon use before the service", async () => {
      rate.count = 31;
      const reply = await billingCall("POST", "subscriptions", {
        ...purchase,
        couponCode: "SAVE10",
      });
      expect(reply.status).toBe(429);
      expect(billing.issue).not.toHaveBeenCalled();
    });

    it("answers refusals and domain errors with public, status-correct codes", async () => {
      billing.issue.mockResolvedValueOnce({ outcome: "REFUSED", reason: "ACCOUNT_TERMINAL" });
      const terminal = await billingCall("POST", "subscriptions", purchase);
      expect(terminal.status).toBe(409);
      expect(terminal.body.error.code).toBe("ACCOUNT_TERMINAL");
      billing.issue.mockResolvedValueOnce({
        outcome: "REFUSED",
        reason: "STALE_PREVIEW",
        net: "31.00000000",
      });
      const stale = await billingCall("POST", "subscriptions", purchase);
      expect(stale.status).toBe(409);
      expect(stale.body.error).toMatchObject({
        code: "BILLING_STALE_PREVIEW",
        details: { net: "31.00000000" },
      });
      billing.issue.mockRejectedValueOnce(new RollingBillingError("WEEKS_NOT_OFFERED"));
      const weeks = await billingCall("POST", "subscriptions", purchase);
      expect(weeks.status).toBe(400);
      expect(weeks.body.error.code).toBe("BILLING_WEEKS_NOT_OFFERED");
      billing.issue.mockRejectedValueOnce(new RollingBillingError("FUNDED_CAPACITY_EXCEEDED"));
      const full = await billingCall("POST", "subscriptions", purchase);
      expect(full.status).toBe(409);
      expect(full.body.error.code).toBe("FUNDED_CAPACITY_EXCEEDED");
      billing.issue.mockRejectedValueOnce(new RollingBillingError("IDEMPOTENCY_CONFLICT"));
      const conflict = await billingCall("POST", "subscriptions", purchase);
      expect(conflict.status).toBe(409);
      expect(conflict.body.error.code).toBe("IDEMPOTENCY_CONFLICT");
      billing.issue.mockRejectedValueOnce(new Error("COUPON_AFFILIATE_MUTUALLY_EXCLUSIVE"));
      expect((await billingCall("POST", "subscriptions", purchase)).body.error.code).toBe(
        "COUPON_AFFILIATE_MUTUALLY_EXCLUSIVE",
      );
    });

    it("renews the caller's own subscription: session owner, path id, no policy re-acceptance", async () => {
      const id = randomUUID();
      const reply = await billingCall("POST", `subscriptions/${id}/renewals`, { weeks: 1 });
      expect(reply.status).toBe(201);
      expect(billing.issue).toHaveBeenCalledWith({
        userId: trader,
        kind: "RENEWAL",
        subscriptionId: id,
        weeks: 1,
        idempotencyKey: "rolling-http-key",
      });
      expect(policies.recordCheckoutAcceptances).not.toHaveBeenCalled();
      const strict = await billingCall("POST", `subscriptions/${id}/renewals`, {
        weeks: 1,
        subscriptionId: randomUUID(),
      });
      expect(strict.status).toBe(400);
      billing.issue.mockRejectedValueOnce(new RollingBillingError("SUBSCRIPTION_NOT_FOUND"));
      const missing = await billingCall("POST", `subscriptions/${id}/renewals`, { weeks: 1 });
      expect(missing.status).toBe(404);
      expect(missing.body.error.code).toBe("SUBSCRIPTION_NOT_FOUND");
      expect(
        (
          await billingCall(
            "POST",
            `subscriptions/${id}/renewals`,
            { weeks: 1 },
            { "idempotency-key": null },
          )
        ).body.error.code,
      ).toBe("IDEMPOTENCY_KEY_REQUIRED");
    });
  });

  describe("paid Funded activation", () => {
    const shell = randomUUID();
    const activation = { fundedAccountId: shell, weeks: 1, acceptCheckoutPolicies: true };
    const fundedView = { ...obligationView, purpose: "FUNDED_ACTIVATION", purchasedWeeks: 1 };

    it("applies the checkout gates in order and never reaches the service when one fails", async () => {
      expect(
        (await billingCall("POST", "funded-activations", activation, { cookie: "" })).status,
      ).toBe(403);
      expect(
        (
          await billingCall("POST", "funded-activations", activation, {
            cookie: `${config.cookies.csrfCookieName}=${csrf}`,
          })
        ).status,
      ).toBe(401);
      const noKey = await billingCall("POST", "funded-activations", activation, {
        "idempotency-key": null,
      });
      expect(noKey.status).toBe(400);
      expect(noKey.body.error.code).toBe("IDEMPOTENCY_KEY_REQUIRED");
      const noAcceptance = await billingCall("POST", "funded-activations", {
        ...activation,
        acceptCheckoutPolicies: false,
      });
      expect(noAcceptance.body.error.code).toBe("POLICY_CHECKOUT_ACCEPTANCE_REQUIRED");
      gates.assertCheckoutAllowed.mockRejectedValueOnce(jurisdictionRestricted(["DECLARED"]));
      expect((await billingCall("POST", "funded-activations", activation)).status).toBe(403);
      expect(policies.recordCheckoutAcceptances).not.toHaveBeenCalled();
      expect(billing.issue).not.toHaveBeenCalled();
    });

    it("rejects a coupon, client prices, plan, size, owner and unknown fields at validation (D5)", async () => {
      for (const extra of [
        { couponCode: "SAVE10" },
        { couponVersion: "1" },
        { amount: "0.01000000" },
        { plan: "TWO_STEP" },
        { size: "100000" },
        { userId: randomUUID() },
        { subscriptionId: randomUUID() },
      ]) {
        const reply = await billingCall("POST", "funded-activations", { ...activation, ...extra });
        expect(reply.status).toBe(400);
        expect(reply.body.error.code).toBe("VALIDATION_FAILED");
      }
      for (const bad of [{ fundedAccountId: "not-a-uuid" }, { weeks: 0 }, { weeks: "1" }]) {
        expect(
          (await billingCall("POST", "funded-activations", { ...activation, ...bad })).status,
        ).toBe(400);
      }
      expect(billing.issue).not.toHaveBeenCalled();
    });

    it("issues for the session owner with the key and the confirmed net, recording the acceptance", async () => {
      billing.issue.mockResolvedValueOnce({ outcome: "ISSUED", obligation: fundedView });
      const reply = await billingCall("POST", "funded-activations", {
        ...activation,
        affiliateCode: "PARTNER1",
        expectedNetAmount: "29.98000000",
      });
      expect(reply.status).toBe(201);
      expect(reply.body.data).toEqual(fundedView);
      expect(billing.issue).toHaveBeenCalledWith({
        userId: trader,
        kind: "FUNDED_ACTIVATION",
        fundedAccountId: shell,
        weeks: 1,
        idempotencyKey: "rolling-http-key",
        affiliateCode: "PARTNER1",
        expectedNetAmount: "29.98000000",
      });
      expect(traderAuth.rateLimitRequest).toHaveBeenCalledWith(
        "checkout",
        expect.any(String),
        trader,
      );
      expect(policies.recordCheckoutAcceptances).toHaveBeenCalledWith(
        trader,
        true,
        expect.anything(),
      );
    });

    it("answers another user's shell with 404 and the funded refusals with their public codes", async () => {
      billing.issue.mockRejectedValueOnce(new RollingBillingError("SUBSCRIPTION_NOT_FOUND"));
      const foreign = await billingCall("POST", "funded-activations", activation);
      expect(foreign.status).toBe(404);
      expect(foreign.body.error.code).toBe("SUBSCRIPTION_NOT_FOUND");
      billing.issue.mockRejectedValueOnce(new RollingBillingError("FUNDED_ACTIVATION_NOT_PENDING"));
      const notPending = await billingCall("POST", "funded-activations", activation);
      expect(notPending.status).toBe(409);
      expect(notPending.body.error.code).toBe("FUNDED_ACTIVATION_NOT_PENDING");
      billing.issue.mockRejectedValueOnce(new RollingBillingError("FREE_FUNDED_FORBIDDEN"));
      expect((await billingCall("POST", "funded-activations", activation)).body.error.code).toBe(
        "BILLING_FREE_FUNDED_FORBIDDEN",
      );
      billing.issue.mockRejectedValueOnce(new RollingBillingError("IDEMPOTENCY_CONFLICT"));
      expect((await billingCall("POST", "funded-activations", activation)).status).toBe(409);
      billing.issue.mockResolvedValueOnce({
        outcome: "REFUSED",
        reason: "STALE_PREVIEW",
        net: "31.00000000",
      });
      const stale = await billingCall("POST", "funded-activations", activation);
      expect(stale.body.error).toMatchObject({
        code: "BILLING_STALE_PREVIEW",
        details: { net: "31.00000000" },
      });
    });

    it("is a guarded route for the authority generation (never exempt)", () => {
      const handlers = RollingBillingController.prototype as unknown as Record<string, unknown>;
      const key = routeKeyOf(RollingBillingController, handlers["fundedActivation"]);
      expect(key).toBe("POST /billing/funded-activations");
      expect(classifyRoute(key!)).toBe("GUARDED");
    });
  });

  // ------------------------------------------------------------------ attribution entry

  describe("affiliate code entry", () => {
    it("records the code for the session user and answers without the affiliate identity", async () => {
      billing.recordAttribution.mockResolvedValueOnce({
        recorded: true,
        supersededPeriodId: null,
        period: {
          id: randomUUID(),
          affiliateId: randomUUID(),
          affiliateCodeId: randomUUID(),
          buyerUserId: trader,
          codeUsed: "PARTNER1",
          source: "CODE_ENTRY",
          recordedAt: new Date("2026-11-03T12:00:00.000Z"),
          expiresAt: new Date("2027-02-01T12:00:00.000Z"),
        },
      });
      const reply = await billingCall("POST", "attribution", { code: "PARTNER1" });
      expect(reply.status).toBe(201);
      expect(reply.body.data).toEqual({
        recorded: true,
        recordedAt: "2026-11-03T12:00:00.000Z",
        expiresAt: "2027-02-01T12:00:00.000Z",
      });
      expect(billing.recordAttribution).toHaveBeenCalledWith(trader, "PARTNER1");
      expect((await billingCall("POST", "attribution", { code: "X", userId: trader })).status).toBe(
        400,
      );
    });

    it("maps invalid and self-referral codes and rate limits enumeration", async () => {
      billing.recordAttribution.mockRejectedValueOnce(
        new AffiliateAttributionError("AFFILIATE_CODE_INVALID"),
      );
      const invalid = await billingCall("POST", "attribution", { code: "NOPE" });
      expect(invalid.status).toBe(400);
      expect(invalid.body.error.code).toBe("AFFILIATE_CODE_INVALID");
      billing.recordAttribution.mockRejectedValueOnce(
        new AffiliateAttributionError("AFFILIATE_SELF_REFERRAL"),
      );
      expect((await billingCall("POST", "attribution", { code: "MINE" })).status).toBe(409);
      rate.count = 31;
      billing.recordAttribution.mockClear();
      expect((await billingCall("POST", "attribution", { code: "SPAM" })).status).toBe(429);
      expect(billing.recordAttribution).not.toHaveBeenCalled();
    });
  });

  // ------------------------------------------------------------------ quotes (real catalog)

  describe("server quote", () => {
    let partner: SeededAffiliate;
    let buyer: string;

    beforeAll(async () => {
      partner = await seedAffiliate(db, T0, "QUOTE1X");
      buyer = trader;
      await db.client.query(
        `INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at)
         VALUES ($1,990001,$2,$2,'ACTIVE',$3,$3)`,
        [trader, `${trader}@quote.example.test`, T0],
      );
    });

    const quote = (body: unknown) => billingCall("POST", "quotes", body);

    it("prices a purchase from the approved catalog without a write and without client money", async () => {
      const before = await db.client.query("SELECT count(*)::int n FROM billing_obligations", []);
      const reply = await quote({ productId: weeklyProduct.id, weeks: 3 });
      expect(reply.status).toBe(201);
      const expected = (
        await db.client.query<{ unit: string; gross: string }>(
          `SELECT unit_price::text AS unit, (unit_price * 3)::numeric(24,8)::text AS gross
             FROM subscription_price_versions
            WHERE plan='ONE_STEP' AND account_size=$1::numeric AND status='PUBLISHED'`,
          [weeklyProduct.size],
        )
      ).rows[0]!;
      expect(reply.body.data).toMatchObject({
        plan: "ONE_STEP",
        weeks: 3,
        unitPrice: expected.unit,
        gross: expected.gross,
        net: expected.gross,
        commissionBasis: expected.gross,
        policyBlockedReason: "UNATTRIBUTED_MULTIWEEK_POLICY_REQUIRED",
      });
      const after = await db.client.query("SELECT count(*)::int n FROM billing_obligations", []);
      expect(after.rows[0]).toEqual(before.rows[0]);
      expect(billing.issue).not.toHaveBeenCalled();
    });

    it("R5-1: an active GLOBAL affiliate discount never applies to a buyer without an attributed code", async () => {
      const admin = await seedAdmin(db, T0);
      const discounts = new AffiliateDiscountService(db.client);
      const draft = await discounts.createDraft(
        { adminId: admin.adminId },
        {
          scope: "GLOBAL",
          affiliateCodeId: null,
          fields: {
            discountType: "PERCENTAGE",
            value: "5",
            capKind: "NONE",
            validFrom: new Date(FROM),
            eligiblePlans: ["ONE_STEP"],
            eligibleSizes: [weeklyProduct.size],
            eligiblePurposes: ["PURCHASE", "RENEWAL", "REACTIVATION"],
          },
          reason: "global quote fixture",
          expectedLatestVersion: 0,
        },
      );
      await discounts.activate(
        { adminId: admin.adminId, auditEventId: await admin.audit("quote.global") },
        draft.id,
        { expectedActiveVersion: null },
      );
      const noAttribution = await quote({ productId: weeklyProduct.id, weeks: 2 });
      expect(noAttribution.status).toBe(201);
      expect(noAttribution.body.data.net).toBe(noAttribution.body.data.gross);
      expect(noAttribution.body.data.discount.source).toBe("NONE");
      // With an attributed code the same GLOBAL version applies (no code-specific version exists yet).
      const attributed = await quote({
        productId: weeklyProduct.id,
        weeks: 2,
        affiliateCode: partner.code,
      });
      expect(attributed.body.data.discount.source).toBe("AFFILIATE_GLOBAL");
      expect(Number(attributed.body.data.net)).toBeLessThan(Number(attributed.body.data.gross));
    });

    it("binds an explicit or stored affiliate code to the active code discount", async () => {
      const admin = await seedAdmin(db, T0);
      const discounts = new AffiliateDiscountService(db.client);
      const draft = await discounts.createDraft(
        { adminId: admin.adminId },
        {
          scope: "CODE",
          affiliateCodeId: partner.codeId,
          fields: {
            discountType: "PERCENTAGE",
            value: "10",
            capKind: "NONE",
            validFrom: new Date(FROM),
            eligiblePlans: ["ONE_STEP"],
            eligibleSizes: [weeklyProduct.size],
            eligiblePurposes: ["PURCHASE", "RENEWAL", "REACTIVATION"],
          },
          reason: "quote fixture",
          expectedLatestVersion: 0,
        },
      );
      await discounts.activate(
        { adminId: admin.adminId, auditEventId: await admin.audit("quote.activate") },
        draft.id,
        { expectedActiveVersion: null },
      );
      const plain = await quote({ productId: weeklyProduct.id, weeks: 2 });
      const withCode = await quote({
        productId: weeklyProduct.id,
        weeks: 2,
        affiliateCode: partner.code.toLowerCase(),
      });
      expect(withCode.status).toBe(201);
      expect(Number(withCode.body.data.net)).toBeLessThan(Number(plain.body.data.net));
      expect(withCode.body.data.commissionBasis).toBe(withCode.body.data.net);
      expect(withCode.body.data.discount.source).toBe("AFFILIATE_CODE");

      const missing = await quote({
        productId: weeklyProduct.id,
        weeks: 2,
        affiliateCode: "NOSUCHCODE",
      });
      expect(missing.status).toBe(400);
      expect(missing.body.error.code).toBe("AFFILIATE_CODE_INVALID");
      // The stored attribution is used when no code is sent.
      await withTransaction(db.client.pool, (tx) =>
        new AffiliateAttributionService().recordCode(tx, {
          buyerUserId: buyer,
          code: partner.code,
          source: "CODE_ENTRY",
        }),
      );
      const stored = await quote({ productId: weeklyProduct.id, weeks: 2 });
      expect(stored.body.data.net).toBe(withCode.body.data.net);
    });

    it("refuses unknown, non-weekly and foreign targets and a malformed target", async () => {
      expect((await quote({ productId: randomUUID(), weeks: 1 })).body.error.code).toBe(
        "WEEKLY_PRODUCT_NOT_SALEABLE",
      );
      const other = await seedUser(db, T0);
      const foreign = await seedRollingObligation(db, {
        userId: other,
        at: T0,
        weeks: 1,
        category: "ORDINARY_RENEWAL",
      });
      const notMine = await quote({ subscriptionId: foreign.subscriptionId, weeks: 1 });
      expect(notMine.status).toBe(404);
      expect(notMine.body.error.code).toBe("SUBSCRIPTION_NOT_FOUND");
      const mine = await seedRollingObligation(db, {
        userId: trader,
        at: T0,
        weeks: 1,
        category: "ORDINARY_RENEWAL",
      });
      const renewal = await quote({ subscriptionId: mine.subscriptionId, weeks: 2 });
      expect(renewal.status).toBe(201);
      expect(renewal.body.data).toMatchObject({ plan: "ONE_STEP", weeks: 2 });
      for (const bad of [
        { productId: weeklyProduct.id, subscriptionId: mine.subscriptionId, weeks: 1 },
        { weeks: 1 },
        { productId: weeklyProduct.id, weeks: 1, amount: "1.00000000" },
        { productId: weeklyProduct.id, weeks: 0 },
      ])
        expect((await quote(bad)).status).toBe(400);
    });
  });

  // ------------------------------------------------------------------ Admin: release held receipt

  describe("release of a held receipt", () => {
    const obligationId = randomUUID();
    const path = `billing/obligations/${obligationId}/release-held-receipt`;
    const body = { reason: "Eligibility cleared by compliance" };

    it("needs PAYMENTS_REVIEW, CSRF, a BILLING_RECEIPT_RELEASE proof and an idempotency key", async () => {
      const key = `release-${randomUUID()}`;
      expect(
        (
          await admin("POST", path, {
            who: manager,
            body,
            key,
            proof: await proof(manager, "BILLING_RECEIPT_RELEASE"),
            csrfHeader: false,
          })
        ).status,
      ).toBe(403);
      const denied = await admin("POST", path, {
        who: nobody,
        body,
        key,
        proof: await proof(nobody, "BILLING_RECEIPT_RELEASE"),
      });
      expect(denied.body.error.code).toBe("ADMIN_PERMISSION_DENIED");
      const noKey = await admin("POST", path, {
        who: manager,
        body,
        proof: await proof(manager, "BILLING_RECEIPT_RELEASE"),
      });
      expect(noKey.body.error.code).toBe("IDEMPOTENCY_KEY_REQUIRED");
      const noProof = await admin("POST", path, { who: manager, body, key });
      expect(noProof.status).toBe(401);
      expect(noProof.body.error.code).toBe("ADMIN_REAUTH_PROOF_REQUIRED");
      const wrong = await admin("POST", path, {
        who: manager,
        body,
        key,
        proof: await proof(manager, "AFFILIATE_DISCOUNT_CHANGE"),
      });
      expect(wrong.body.error.code).toBe("ADMIN_REAUTH_PROOF_INVALID");
      expect(
        (
          await admin("POST", path, {
            who: manager,
            body: { reason: "ok reason", extra: 1 },
            key,
            proof: await proof(manager, "BILLING_RECEIPT_RELEASE"),
          })
        ).status,
      ).toBe(400);
      expect(billing.releaseHeldReceipt).not.toHaveBeenCalled();
    });

    it("releases with the recorded audit event id, stores the result and replays it once", async () => {
      billing.releaseHeldReceipt.mockResolvedValue({
        outcome: "GRANTED",
        released: true,
        kind: "INITIAL",
        periodId: randomUUID(),
        startText: "2026-11-03 12:00:00+00",
        endText: "2026-11-10 12:00:00+00",
      });
      const key = `release-${randomUUID()}`;
      const first = await admin("POST", path, {
        who: manager,
        body,
        key,
        proof: await proof(manager, "BILLING_RECEIPT_RELEASE"),
      });
      expect(first.status).toBe(201);
      expect(first.body.data.outcome).toBe("GRANTED");
      const all = await auditRows(first.requestId);
      // RV5-2: the write-ahead event plus the `_COMPLETED` event written in the transaction that completes the key.
      expect(all.map((row) => row.action).sort()).toEqual([
        "BILLING_HELD_RECEIPT_RELEASE",
        "BILLING_HELD_RECEIPT_RELEASE_COMPLETED",
      ]);
      const rows = all.filter((row) => row.action === "BILLING_HELD_RECEIPT_RELEASE");
      expect(rows[0]).toMatchObject({
        action: "BILLING_HELD_RECEIPT_RELEASE",
        actor_id: manager.adminId,
        after: { reason: body.reason },
      });
      expect(all.find((row) => row.action.endsWith("_COMPLETED"))).toMatchObject({
        actor_id: manager.adminId,
        after: { auditEventId: rows[0]!.id, idempotentReplay: false },
      });
      expect(billing.releaseHeldReceipt).toHaveBeenCalledWith(manager.adminId, obligationId, {
        reason: body.reason,
        auditEventId: rows[0]!.id,
      });
      const replay = await admin("POST", path, {
        who: manager,
        body,
        key,
        proof: await proof(manager, "BILLING_RECEIPT_RELEASE"),
      });
      expect(replay.body.meta.replayed).toBe(true);
      expect(replay.body.data).toEqual(first.body.data);
      expect(billing.releaseHeldReceipt).toHaveBeenCalledTimes(1);
      const changed = await admin("POST", path, {
        who: manager,
        body: { reason: "A different reason" },
        key,
        proof: await proof(manager, "BILLING_RECEIPT_RELEASE"),
      });
      expect(changed.status).toBe(409);
      expect(changed.body.error.code).toBe("IDEMPOTENCY_CONFLICT");
      const stored = await db.client.query<{ scope: string; status: string }>(
        "SELECT scope,status FROM idempotency_records WHERE idempotency_key=$1",
        [`${manager.adminId}:${key}`],
      );
      expect(stored.rows).toEqual([
        { scope: "billing-admin:release-held-receipt", status: "COMPLETED" },
      ]);
    });

    it("answers a service refusal with a public code and records the failed attempt", async () => {
      billing.releaseHeldReceipt.mockRejectedValueOnce(
        new RollingBillingError("BILLING_RELEASE_NOT_HELD"),
      );
      const refused = await admin("POST", path, {
        who: manager,
        body,
        key: `release-${randomUUID()}`,
        proof: await proof(manager, "BILLING_RECEIPT_RELEASE"),
      });
      expect(refused.status).toBe(409);
      expect(refused.body.error.code).toBe("BILLING_RELEASE_NOT_HELD");
      expect((await auditRows(refused.requestId)).map((row) => row.action)).toEqual([
        "BILLING_HELD_RECEIPT_RELEASE",
        "BILLING_HELD_RECEIPT_RELEASE_FAILED",
      ]);
      billing.releaseHeldReceipt.mockRejectedValueOnce(
        new RollingBillingError("BILLING_RELEASE_PAYMENT_REFUNDED"),
      );
      const refunded = await admin("POST", path, {
        who: manager,
        body,
        key: `release-${randomUUID()}`,
        proof: await proof(manager, "BILLING_RECEIPT_RELEASE"),
      });
      expect(refunded.status).toBe(409);
      expect(refunded.body.error.code).toBe("BILLING_RELEASE_PAYMENT_REFUNDED");
      billing.releaseHeldReceipt.mockRejectedValueOnce(
        new RollingBillingError("BILLING_OBLIGATION_NOT_FOUND"),
      );
      expect(
        (
          await admin("POST", path, {
            who: manager,
            body,
            key: `release-${randomUUID()}`,
            proof: await proof(manager, "BILLING_RECEIPT_RELEASE"),
          })
        ).status,
      ).toBe(404);
    });
  });

  // ------------------------------------------------------------------ Admin: rolling coupon

  describe("rolling coupon campaigns", () => {
    const terms = {
      productIds: [] as string[],
      accountSizes: [] as string[],
      allActiveProducts: true,
      purposes: ["SUBSCRIPTION_PURCHASE", "SUBSCRIPTION_RENEWAL"],
      firstPurchaseOnly: false,
      customerIds: [] as string[],
    };
    const campaign = (code: string, overrides: Record<string, unknown> = {}) => ({
      code,
      campaignName: "Rolling launch",
      description: "No Monday window",
      discountType: "PERCENTAGE",
      discountValue: "10",
      active: true,
      draft: false,
      startsAt: "2026-11-01T00:00:00.000Z",
      expiresAt: "2099-01-01T00:00:00.000Z",
      globalUsageLimit: 100,
      budget: null,
      terms,
      reason: "launch campaign",
      ...overrides,
    });

    it("creates a rolling campaign (no Monday period) and keeps the legacy shape out", async () => {
      const created = await admin("POST", "coupons/rolling", {
        who: manager,
        body: campaign("ROLL10"),
      });
      expect(created.status).toBe(201);
      expect(created.body.data.weekly_period_start).toBeNull();
      const rows = await auditRows(created.requestId);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.action).toBe("COUPON_ROLLING_CREATE");
      const stored = await db.client.query<{ weekly_period_start: Date | null; terms: unknown }>(
        "SELECT weekly_period_start,terms FROM coupons WHERE code_normalized='ROLL10'",
        [],
      );
      expect(stored.rows[0]!.weekly_period_start).toBeNull();
      // A Monday period or the Funded unlock purpose cannot be sent to the rolling route.
      expect(
        (
          await admin("POST", "coupons/rolling", {
            who: manager,
            body: campaign("ROLLMON", { weeklyPeriodStart: "2026-11-09T00:00:00.000Z" }),
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await admin("POST", "coupons/rolling", {
            who: manager,
            body: campaign("ROLLFUND", { terms: { ...terms, purposes: ["FUNDED_UNLOCK"] } }),
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await admin("POST", "coupons/rolling", {
            who: manager,
            body: campaign("ROLLWIN", {
              startsAt: "2026-12-01T00:00:00.000Z",
              expiresAt: "2026-11-01T00:00:00.000Z",
            }),
          })
        ).status,
      ).toBe(400);
      const duplicate = await admin("POST", "coupons/rolling", {
        who: manager,
        body: campaign("ROLL10"),
      });
      expect(duplicate.status).toBe(409);
      expect(duplicate.body.error.code).toBe("COUPON_CODE_EXISTS");
    });

    it("saves an existing rolling campaign through PATCH rolling/:id: version-fenced, audited, code and kind immutable", async () => {
      const created = await admin("POST", "coupons/rolling", {
        who: manager,
        body: campaign("ROLLEDIT", { active: false, draft: true }),
      });
      expect(created.status).toBe(201);
      const id = created.body.data.id as string;
      const saved = await admin("PATCH", `coupons/rolling/${id}`, {
        who: manager,
        body: campaign("ROLLEDIT", {
          active: true,
          draft: false,
          campaignName: "Rolling launch v2",
          version: created.body.data.version,
        }),
      });
      expect(saved.status).toBe(200);
      expect(saved.body.data).toMatchObject({
        id,
        campaign_name: "Rolling launch v2",
        active: true,
        weekly_period_start: null,
      });
      const rows = await auditRows(saved.requestId);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.action).toBe("COUPON_ROLLING_UPDATE");
      const stale = await admin("PATCH", `coupons/rolling/${id}`, {
        who: manager,
        body: campaign("ROLLEDIT", { version: created.body.data.version }),
      });
      expect(stale.status).toBe(409);
      expect(stale.body.error.code).toBe("COUPON_VERSION_CONFLICT");
      const renamed = await admin("PATCH", `coupons/rolling/${id}`, {
        who: manager,
        body: campaign("ROLLOTHER", { version: saved.body.data.version }),
      });
      expect(renamed.body.error.code).toBe("COUPON_CODE_IMMUTABLE");
      const noVersion = await admin("PATCH", `coupons/rolling/${id}`, {
        who: manager,
        body: campaign("ROLLEDIT"),
      });
      expect(noVersion.status).toBe(409);
      expect(
        (
          await admin("PATCH", `coupons/rolling/${id}`, {
            who: nobody,
            body: campaign("ROLLEDIT", { version: saved.body.data.version }),
          })
        ).body.error.code,
      ).toBe("ADMIN_PERMISSION_DENIED");
      expect(
        (
          await admin("PATCH", `coupons/rolling/${randomUUID()}`, {
            who: manager,
            body: campaign("ROLLEDIT", { version: "1" }),
          })
        ).status,
      ).toBe(404);
    });

    it("requires PRODUCTS_MANAGE, and a Super Admin with a COUPON_FREE_GRANT proof for a free campaign", async () => {
      expect(
        (await admin("POST", "coupons/rolling", { who: nobody, body: campaign("ROLLNONE") })).body
          .error.code,
      ).toBe("ADMIN_PERMISSION_DENIED");
      const free = campaign("ROLLFREE", { discountValue: "100" });
      const notSuper = await admin("POST", "coupons/rolling", { who: manager, body: free });
      expect(notSuper.status).toBe(403);
      const noProof = await admin("POST", "coupons/rolling", { who: superAdmin, body: free });
      expect(noProof.body.error.code).toBe("ADMIN_REAUTH_PROOF_REQUIRED");
      const approved = await admin("POST", "coupons/rolling", {
        who: superAdmin,
        body: free,
        proof: await proof(superAdmin, "COUPON_FREE_GRANT"),
      });
      expect(approved.status).toBe(201);
      expect(approved.body.data.free_grant_approved_by).toBe(superAdmin.adminId);
      const exists = await db.client.query(
        "SELECT 1 FROM coupons WHERE code_normalized='ROLLFREE'",
        [],
      );
      expect(exists.rowCount).toBe(1);
      const refused = await db.client.query(
        "SELECT 1 FROM coupons WHERE code_normalized='ROLLNONE'",
        [],
      );
      expect(refused.rowCount).toBe(0);
    });
  });
});
