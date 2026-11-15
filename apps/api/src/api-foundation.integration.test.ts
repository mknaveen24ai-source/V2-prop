import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Body,
  Controller,
  Get,
  Module,
  Post,
  Req,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { FileInterceptor } from "@nestjs/platform-express";
import { ApiBody } from "@nestjs/swagger";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { loadApiConfig, type ApiConfig } from "@propfirm/config/server";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  setAuthorityStateForTest,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { AppModule } from "./app.module.js";
import { API_PREFIX, configureApiApplication } from "./application.js";
import {
  PaymentIpnSignatureError,
  ReceivePaymentIpnUseCase,
} from "./modules/commerce/application/index.js";
import { NowPaymentsIpnController } from "./modules/commerce/presentation/nowpayments-ipn.controller.js";
import { RuntimeClients } from "./platform/infrastructure/runtime-clients.js";
import { AdminAuthService } from "./modules/auth/admin/admin-auth.service.js";
import { AdminAuthController } from "./modules/auth/admin/admin-auth.controller.js";
import { SupportAuthService } from "./modules/auth/support/support-auth.service.js";
import { SupportAuthController } from "./modules/auth/support/support-auth.controller.js";
import type { INestApplication } from "@nestjs/common";
import type { OpenAPIObject } from "@nestjs/swagger";
import { HealthController } from "./modules/health/health.controller.js";
import { HealthService } from "./modules/health/health.service.js";
import { ApiErrorFilter } from "./platform/http/api-error.filter.js";

const require = createRequire(import.meta.url);
// Resolve the actual transitive modules used by the adapter and Swagger.
const swaggerRequire = createRequire(require.resolve("@nestjs/swagger/package.json"));
const yaml = swaggerRequire("js-yaml") as { load(value: string): unknown };

interface UploadFile {
  filename: string;
  path: string;
  size: number;
}

interface UploadStorage {
  _handleFile(
    request: IncomingMessage,
    file: UploadFile,
    callback: (error: Error | null, info?: UploadFile) => void,
  ): void;
  _removeFile(
    request: IncomingMessage,
    file: UploadFile,
    callback: (error: Error | null) => void,
  ): void;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((fulfill) => {
    resolve = fulfill;
  });
  return { promise, resolve };
}

async function createSecurityFixture(
  overrides: Partial<Pick<ApiConfig, "appEnv" | "trustedProxyHops">> = {},
  storageFactory?: (directory: string) => UploadStorage,
  observeRequest?: (request: IncomingMessage) => void,
) {
  const directory = await mkdtemp(join(tmpdir(), "prop-venturas-http-security-"));
  let completedUploads = 0;
  let completedJsonRequests = 0;

  @Controller("security-fixture")
  class SecurityFixtureController {
    @Get("client-ip")
    clientIp(@Req() request: { ip: string; ips: string[]; socket: { remoteAddress: string } }) {
      return { ip: request.ip, ips: request.ips, remoteAddress: request.socket.remoteAddress };
    }

    @Post("echo")
    @ApiBody({
      schema: {
        type: "object",
        properties: { message: { type: "string" } },
        required: ["message"],
      },
    })
    echo(@Body() body: unknown) {
      completedJsonRequests += 1;
      return body;
    }

    @Post("upload")
    @UseInterceptors(
      FileInterceptor("document", {
        dest: directory,
        limits: { fileSize: 16, files: 1 },
        ...(storageFactory === undefined ? {} : { storage: storageFactory(directory) }),
      }),
    )
    upload(@UploadedFile() file: UploadFile) {
      completedUploads += 1;
      return { filename: file.filename, size: file.size };
    }
  }

  @Module({ controllers: [SecurityFixtureController] })
  class SecurityFixtureModule {}

  const app = await NestFactory.create(SecurityFixtureModule, {
    logger: false,
    abortOnError: false,
    rawBody: true,
  });
  try {
    if (observeRequest !== undefined) {
      app.use((request: IncomingMessage, _response: unknown, next: () => void) => {
        observeRequest(request);
        next();
      });
    }
    app.useGlobalFilters(new ApiErrorFilter());
    const document = configureApiApplication(app, {
      ...loadApiConfig({
        APP_ENV: "test",
        NODE_ENV: "test",
        DATABASE_URL: "postgresql://127.0.0.1/http_fixture_test",
        REDIS_URL: "redis://127.0.0.1",
      }),
      ...overrides,
    });
    await app.listen(0, "127.0.0.1");
    return {
      app,
      document,
      directory,
      origin: await app.getUrl(),
      completedUploads: () => completedUploads,
      completedJsonRequests: () => completedJsonRequests,
    };
  } catch (error) {
    try {
      await app.close();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
    throw error;
  }
}

function multipart(field: string, contents: string) {
  const form = new FormData();
  form.append(field, new Blob([contents], { type: "text/plain" }), "fixture.txt");
  return form;
}

// Vitest's source transform does not emit TypeScript constructor metadata.
Reflect.defineMetadata(
  "design:paramtypes",
  [ReceivePaymentIpnUseCase, RuntimeClients],
  NowPaymentsIpnController,
);
Reflect.defineMetadata("design:paramtypes", [AdminAuthService], AdminAuthController);
Reflect.defineMetadata("design:paramtypes", [SupportAuthService], SupportAuthController);
Reflect.defineMetadata("design:paramtypes", [HealthService], HealthController);

const EXPECTED_AUTH_ROUTES = [
  "/api/v1/admin/accounts",
  "/api/v1/admin/accounts/{accountId}/trade-history",
  "/api/v1/admin/accounts/{id}",
  "/api/v1/admin/accounts/{id}/boundary-days",
  "/api/v1/admin/accounts/{id}/boundary-days/{day}/release",
  "/api/v1/admin/accounts/{id}/deletion-preview",
  "/api/v1/admin/accounts/{id}/lifecycle",
  "/api/v1/admin/accounts/{id}/lock",
  "/api/v1/admin/accounts/{id}/unlock",
  "/api/v1/admin/admin-users",
  "/api/v1/admin/admin-users/{id}",
  "/api/v1/admin/admin-users/{id}/access",
  "/api/v1/admin/admin-users/{id}/disable",
  "/api/v1/admin/admin-users/{id}/enable",
  "/api/v1/admin/admin-users/{id}/revoke-sessions",
  "/api/v1/admin/affiliate-discounts",
  "/api/v1/admin/affiliate-discounts/drafts",
  "/api/v1/admin/affiliate-discounts/drafts/{id}",
  "/api/v1/admin/affiliate-discounts/preview",
  "/api/v1/admin/affiliate-discounts/{id}/activate",
  "/api/v1/admin/affiliate-discounts/{id}/disable",
  "/api/v1/admin/affiliate-pricing/preview",
  "/api/v1/admin/affiliates",
  "/api/v1/admin/affiliates/category-policy",
  "/api/v1/admin/affiliates/category-policy/drafts",
  "/api/v1/admin/affiliates/category-policy/drafts/{id}",
  "/api/v1/admin/affiliates/category-policy/history",
  "/api/v1/admin/affiliates/category-policy/preview",
  "/api/v1/admin/affiliates/category-policy/{id}/activate",
  "/api/v1/admin/affiliates/codes",
  "/api/v1/admin/affiliates/codes/{codeId}/commission-settings",
  "/api/v1/admin/affiliates/codes/{codeId}/discount-settings",
  "/api/v1/admin/affiliates/codes/{codeId}/discount-settings/drafts",
  "/api/v1/admin/affiliates/codes/{codeId}/discount-settings/drafts/{id}",
  "/api/v1/admin/affiliates/codes/{codeId}/discount-settings/preview",
  "/api/v1/admin/affiliates/codes/{codeId}/discount-settings/{id}/activate",
  "/api/v1/admin/affiliates/codes/{codeId}/discount-settings/{id}/disable",
  "/api/v1/admin/affiliates/withdrawals",
  "/api/v1/admin/affiliates/withdrawals/{id}/attempts",
  "/api/v1/admin/affiliates/withdrawals/{id}/decision",
  "/api/v1/admin/affiliates/{id}",
  "/api/v1/admin/affiliates/{id}/ledger",
  "/api/v1/admin/audit",
  "/api/v1/admin/audit-events",
  "/api/v1/admin/audit/{id}",
  "/api/v1/admin/auth/login",
  "/api/v1/admin/auth/logout",
  "/api/v1/admin/auth/logout-all",
  "/api/v1/admin/auth/reauth",
  "/api/v1/admin/auth/refresh",
  "/api/v1/admin/auth/sessions",
  "/api/v1/admin/auth/sessions/{sessionId}",
  "/api/v1/admin/auth/verify-2fa",
  "/api/v1/admin/billing",
  "/api/v1/admin/billing/capabilities",
  "/api/v1/admin/billing/obligations/{id}/release-held-receipt",
  "/api/v1/admin/billing/prices",
  "/api/v1/admin/billing/prices/{plan}/{size}/history",
  "/api/v1/admin/billing/schedules",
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
  "/api/v1/admin/challenge-reviews/{attemptId}/reconciliation/resolve",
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
  "/api/v1/admin/coupons",
  "/api/v1/admin/coupons/analytics",
  "/api/v1/admin/coupons/catalog",
  "/api/v1/admin/coupons/estimate",
  "/api/v1/admin/coupons/rolling",
  "/api/v1/admin/coupons/rolling/{id}",
  "/api/v1/admin/coupons/{id}",
  "/api/v1/admin/coupons/{id}/audit",
  "/api/v1/admin/coupons/{id}/deactivate",
  "/api/v1/admin/coupons/{id}/redemptions",
  "/api/v1/admin/funded",
  "/api/v1/admin/funded/{id}/activate",
  "/api/v1/admin/governance",
  "/api/v1/admin/governance/{id}/decision",
  "/api/v1/admin/insights/analytics",
  "/api/v1/admin/insights/overview",
  "/api/v1/admin/insights/weekly-tiers",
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
  "/api/v1/admin/kyc/{caseId}/screening",
  "/api/v1/admin/kyc/{caseId}/start-review",
  "/api/v1/admin/news-calendar",
  "/api/v1/admin/news-calendar/draft",
  "/api/v1/admin/news-calendar/upcoming",
  "/api/v1/admin/news-calendar/{week}/history",
  "/api/v1/admin/news-calendar/{week}/publish",
  "/api/v1/admin/news-calendar/{week}/review",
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
  "/api/v1/admin/payouts/reconciliation",
  "/api/v1/admin/payouts/{payoutId}/paid",
  "/api/v1/admin/payouts/{payoutId}/proceed",
  "/api/v1/admin/payouts/{payoutId}/proceed-preview",
  "/api/v1/admin/payouts/{payoutId}/reconciliation/resolve",
  "/api/v1/admin/payouts/{payoutId}/risk-flags",
  "/api/v1/admin/payouts/{payoutId}/transition",
  "/api/v1/admin/policies",
  "/api/v1/admin/policies/{id}",
  "/api/v1/admin/policies/{id}/publish",
  "/api/v1/admin/privacy/erasures",
  "/api/v1/admin/privacy/erasures/{requestId}/execute",
  "/api/v1/admin/privacy/erasures/{requestId}/review",
  "/api/v1/admin/privacy/exports",
  "/api/v1/admin/risk-flags",
  "/api/v1/admin/risk-flags/{id}",
  "/api/v1/admin/risk-flags/{id}/review",
  "/api/v1/admin/risk-holds",
  "/api/v1/admin/risk-holds/{id}",
  "/api/v1/admin/risk-holds/{id}/resolve",
  "/api/v1/admin/system-health",
  "/api/v1/admin/traders/{traderId}/evaluations/{challengeId}",
  "/api/v1/admin/traders/{traderId}/evaluations/{challengeId}/phases/{phaseNumber}/attempts/{attemptId}",
  "/api/v1/admin/traders/{traderId}/trade-history",
  "/api/v1/admin/users",
  "/api/v1/admin/users/search",
  "/api/v1/admin/users/{id}",
  "/api/v1/admin/users/{id}/journey",
  "/api/v1/admin/users/{id}/logout-all",
  "/api/v1/admin/users/{id}/reactivate",
  "/api/v1/admin/users/{id}/sessions",
  "/api/v1/admin/users/{id}/suspend",
  "/api/v1/affiliate/balance",
  "/api/v1/affiliate/withdrawals",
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
  "/api/v1/billing/affiliate",
  "/api/v1/billing/attribution",
  "/api/v1/billing/capabilities",
  "/api/v1/billing/dashboard",
  "/api/v1/billing/funded-activations",
  "/api/v1/billing/obligations/{id}/payments",
  "/api/v1/billing/payments/{id}",
  "/api/v1/billing/quotes",
  "/api/v1/billing/subscriptions",
  "/api/v1/billing/subscriptions/{id}/renewals",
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
  "/api/v1/internal/account-lifecycle/sweep",
  "/api/v1/internal/challenges/attempts/{attemptId}/evaluate-completion",
  "/api/v1/internal/competitions/awards/{awardId}/fulfill-free-challenge",
  "/api/v1/internal/fraud/identity-scan",
  "/api/v1/internal/payments/reconcile",
  "/api/v1/internal/payouts/reconcile",
  "/api/v1/internal/privacy/process",
  "/api/v1/internal/realtime/tickets/consume",
  "/api/v1/internal/realtime/tickets/validate",
  "/api/v1/kyc",
  "/api/v1/kyc/{caseId}/submissions",
  "/api/v1/me",
  "/api/v1/me/policies",
  "/api/v1/me/policies/accept",
  "/api/v1/me/profile",
  "/api/v1/me/security",
  "/api/v1/payouts",
  "/api/v1/payouts/competition-prizes",
  "/api/v1/payouts/eligibility",
  "/api/v1/policies/{type}",
  "/api/v1/policies/{type}/versions/{version}",
  "/api/v1/privacy/erasure",
  "/api/v1/privacy/exports",
  "/api/v1/privacy/exports/{exportId}/download",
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
  "/api/v1/support-agent/tickets/{id}/account-lifecycles",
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
  "/api/v1/trading/account-lifecycles",
  "/api/v1/trading/accounts",
  "/api/v1/trading/accounts/{accountId}/analytics",
  "/api/v1/trading/accounts/{accountId}/entitlement",
  "/api/v1/trading/accounts/{accountId}/lifecycle",
  "/api/v1/trading/accounts/{accountId}/orders",
  "/api/v1/trading/accounts/{accountId}/orders/{orderId}/cancel",
  "/api/v1/trading/accounts/{accountId}/positions",
  "/api/v1/trading/accounts/{accountId}/positions/{positionId}/close",
  "/api/v1/trading/accounts/{accountId}/positions/{positionId}/protection",
  "/api/v1/trading/accounts/{accountId}/snapshot",
  "/api/v1/trading/accounts/{accountId}/trade-history",
  "/api/v1/trading/symbols",
  "/api/v1/trading/symbols/{symbol}/bars",
  "/api/v1/webhooks/payments/nowpayments",
];

describe("live API foundation", () => {
  let app: INestApplication;
  let openApi: OpenAPIObject;
  let origin: string;
  let authorityDatabase: IsolatedTestDatabase | undefined;

  beforeAll(async () => {
    // The live API refuses to boot unless the owner generation is LIVE (Phase 9 design 3), so the real
    // application module is booted against a migrated disposable database moved to LIVE.
    const config = loadDatabaseToolingConfig();
    authorityDatabase = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(config),
      migrationsFolder: fileURLToPath(
        new URL("../../../packages/database/src/migrations", import.meta.url),
      ),
    });
    await setAuthorityStateForTest(authorityDatabase, "LIVE");
    const databaseUrl = new URL(config.databaseUrl);
    databaseUrl.pathname = "/" + authorityDatabase.databaseName;
    vi.stubEnv("DATABASE_URL", databaseUrl.toString());
    app = await NestFactory.create(AppModule, {
      abortOnError: false,
      logger: false,
      rawBody: true,
    });
    openApi = configureApiApplication(app);
    await app.listen(0, "127.0.0.1");
    origin = await app.getUrl();
  }, 60_000);

  afterAll(async () => {
    if (app !== undefined) await app.close();
    vi.unstubAllEnvs();
    if (authorityDatabase !== undefined) {
      await authorityDatabase.close();
      await authorityDatabase.destroy();
    }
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
    "/api/v1/admin/insights/weekly-tiers",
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

  it.each([
    "/api/v1/auth/sessions",
    "/api/v1/admin/auth/sessions",
    "/api/v1/support-agent/auth/sessions",
  ])("protects session listings at %s with the surface's access cookie", async (path) => {
    const response = await fetch(`${origin}${path}`);
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: { code: "AUTHENTICATION_REQUIRED" } });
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
    const connect = vi.spyOn(clients, "connect").mockResolvedValue(undefined);
    const rateLimit = vi.spyOn(clients.redis, "eval").mockResolvedValue([1, 60]);
    const receiver = app.get(ReceivePaymentIpnUseCase);
    const execute = vi.spyOn(receiver, "execute").mockImplementation((input) => {
      expect(Buffer.isBuffer(input.rawBody)).toBe(true);
      expect(input.rawBody.toString("utf8")).toBe("{}");
      return Promise.reject(new PaymentIpnSignatureError());
    });
    try {
      const webhook = await fetch(`${origin}/api/v1/webhooks/payments/nowpayments`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      // The only authentication on the route is the provider signature (never a session).
      expect(webhook.status).toBe(401);
      await expect(webhook.json()).resolves.toMatchObject({
        error: { code: "PAYMENT_CALLBACK_SIGNATURE_INVALID" },
      });
    } finally {
      execute.mockRestore();
      rateLimit.mockRestore();
      connect.mockRestore();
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

  it("serializes the same application schema as OpenAPI JSON and YAML", async () => {
    const jsonResponse = await fetch(`${origin}/api/v1/docs-json`);
    const yamlResponse = await fetch(`${origin}/api/v1/docs-yaml`);
    expect(jsonResponse.status).toBe(200);
    expect(yamlResponse.status).toBe(200);
    expect(yamlResponse.headers.get("content-type")).toContain("text/yaml");
    const document: unknown = await jsonResponse.json();
    expect(document).toEqual(JSON.parse(JSON.stringify(openApi)));
    expect(yaml.load(await yamlResponse.text())).toEqual(document);
  });

  it("serves unauthenticated liveness without framework disclosure", async () => {
    const response = await fetch(`${origin}/api/v1/health/live`);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ status: "alive" });
    expect(response.headers.get("x-powered-by")).toBeNull();
  });
});

describe("dependency security HTTP regressions", () => {
  const fixtures: Awaited<ReturnType<typeof createSecurityFixture>>[] = [];
  async function fixture(
    overrides: Partial<Pick<ApiConfig, "appEnv" | "trustedProxyHops">> = {},
    storageFactory?: (directory: string) => UploadStorage,
    observeRequest?: (request: IncomingMessage) => void,
  ) {
    const created = await createSecurityFixture(overrides, storageFactory, observeRequest);
    fixtures.push(created);
    return created;
  }

  afterEach(async () => {
    for (const created of fixtures.splice(0)) {
      try {
        await created.app.close();
      } finally {
        await rm(created.directory, { recursive: true, force: true });
      }
      await expect(stat(created.directory)).rejects.toMatchObject({ code: "ENOENT" });
    }
  });

  it("S-04: sends helmet hardening headers and a deny-all CSP on production API responses", async () => {
    const created = await fixture({ appEnv: "production" });
    const response = await fetch(`${created.origin}/api/v1/security-fixture/client-ip`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-security-policy")).toBe(
      "default-src 'none';frame-ancestors 'none';base-uri 'none';form-action 'none'",
    );
    expect(response.headers.get("strict-transport-security")).toBe(
      "max-age=31536000; includeSubDomains; preload",
    );
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(response.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(response.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(response.headers.get("x-powered-by")).toBeNull();
  });

  it.each(["staging", "production"] as const)(
    "S-09: serves no API documentation in %s",
    async (appEnv) => {
      const created = await fixture({ appEnv });
      for (const path of ["/api/v1/docs", "/api/v1/docs-json", "/api/v1/docs-yaml"]) {
        expect((await fetch(`${created.origin}${path}`)).status, path).toBe(404);
      }
    },
  );

  it("ignores forwarded IP headers with the default trusted-proxy configuration", async () => {
    const created = await fixture();
    const response = await fetch(`${created.origin}/api/v1/security-fixture/client-ip`, {
      headers: {
        "x-forwarded-for": "198.51.100.10, 203.0.113.20",
        forwarded: 'for="[::ffff:192.0.2.99]"',
        "x-real-ip": "192.0.2.99",
      },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ip: "127.0.0.1",
      ips: [],
      remoteAddress: "127.0.0.1",
    });
  });

  it.each([
    [0, "127.0.0.1", []],
    [1, "203.0.113.20", ["203.0.113.20"]],
    [2, "198.51.100.10", ["198.51.100.10", "203.0.113.20"]],
  ] as const)(
    "selects the existing client IP with %i trusted hops",
    async (trustedProxyHops, ip, ips) => {
      const created = await fixture({ trustedProxyHops });
      const response = await fetch(`${created.origin}/api/v1/security-fixture/client-ip`, {
        headers: { "x-forwarded-for": "198.51.100.10, 203.0.113.20" },
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ip, ips, remoteAddress: "127.0.0.1" });
    },
  );

  it("ignores unrelated forwarding headers and untrusted entries beyond the numeric hop limit", async () => {
    const created = await fixture({ trustedProxyHops: 1 });
    const response = await fetch(`${created.origin}/api/v1/security-fixture/client-ip`, {
      headers: {
        "x-forwarded-for": "unknown, , 203.0.113.20",
        forwarded: "for=192.0.2.99",
        "x-real-ip": "192.0.2.99",
      },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ip: "203.0.113.20", ips: ["203.0.113.20"] });
    const withoutForwardedFor = await fetch(`${created.origin}/api/v1/security-fixture/client-ip`, {
      headers: { forwarded: "for=192.0.2.99", "x-real-ip": "192.0.2.99" },
    });
    expect(await withoutForwardedFor.json()).toMatchObject({ ip: "127.0.0.1", ips: [] });
  });

  it("stores a valid multipart upload at the configured size limit", async () => {
    const created = await fixture();
    const contents = "a".repeat(16);
    const response = await fetch(`${created.origin}/api/v1/security-fixture/upload`, {
      method: "POST",
      body: multipart("document", contents),
    });
    expect(response.status).toBe(201);
    const body = (await response.json()) as { filename: string; size: number };
    expect(body.size).toBe(16);
    expect(await readdir(created.directory)).toEqual([body.filename]);
    expect(await readFile(join(created.directory, body.filename), "utf8")).toBe(contents);
    expect(created.completedUploads()).toBe(1);
  });

  it("maps unexpected file fields to HTTP 400 without retaining files", async () => {
    const created = await fixture();
    const response = await fetch(`${created.origin}/api/v1/security-fixture/upload`, {
      method: "POST",
      body: multipart("unexpected", "fixture"),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "REQUEST_FAILED" } });
    expect(await readdir(created.directory)).toEqual([]);
    expect(created.completedUploads()).toBe(0);
  });

  it("enforces the multipart size limit with HTTP 413 and removes the partial file", async () => {
    const created = await fixture();
    const response = await fetch(`${created.origin}/api/v1/security-fixture/upload`, {
      method: "POST",
      body: multipart("document", "a".repeat(17)),
    });
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ error: { code: "REQUEST_FAILED" } });
    expect(await readdir(created.directory)).toEqual([]);
    expect(created.completedUploads()).toBe(0);
  });

  it.each([
    ["multipart/form-data", "missing boundary"],
    [
      "multipart/form-data; boundary=fixture",
      "--fixture\r\ninvalid header\r\n\r\nx\r\n--fixture--\r\n",
    ],
    [
      "multipart/form-data; boundary=fixture",
      '--fixture\r\nContent-Disposition: form-data; name="document"; filename="fixture.txt"\r\nContent-Type: text/plain\r\n\r\ntruncated',
    ],
  ])(
    "rejects malformed multipart content (%s) with HTTP 400 and cleans up",
    async (contentType, body) => {
      const created = await fixture();
      const response = await fetch(`${created.origin}/api/v1/security-fixture/upload`, {
        method: "POST",
        headers: { "content-type": contentType },
        body,
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: "REQUEST_FAILED" } });
      expect(await readdir(created.directory)).toEqual([]);
      expect(created.completedUploads()).toBe(0);
    },
  );

  it("removes a disk upload that finishes after an abort before filename assignment", async () => {
    const filenameEntered = deferred<void>();
    const bodyParsed = deferred<void>();
    const requestAborted = deferred<void>();
    const storageFinished = deferred<UploadFile | undefined>();
    const fileRemoved = deferred<Error | null>();
    const removedPaths: string[] = [];
    let releaseFilename: (() => void) | undefined;
    const adapterRequire = createRequire(require.resolve("@nestjs/platform-express/package.json"));
    const multer = adapterRequire("multer") as {
      diskStorage(options: {
        destination: string;
        filename(
          request: IncomingMessage,
          file: UploadFile,
          callback: (error: Error | null, name: string) => void,
        ): void;
      }): UploadStorage;
    };
    const created = await fixture(
      {},
      (directory) => {
        const disk = multer.diskStorage({
          destination: directory,
          filename(request, _file, callback) {
            request.once("aborted", () => requestAborted.resolve(undefined));
            releaseFilename = () => {
              releaseFilename = undefined;
              callback(null, "aborted.txt");
            };
            filenameEntered.resolve(undefined);
          },
        });
        return {
          _handleFile(request, file, callback) {
            disk._handleFile(request, file, (error, info) => {
              callback(error, info);
              storageFinished.resolve(info);
            });
          },
          _removeFile(request, file, callback) {
            removedPaths.push(file.path);
            disk._removeFile(request, file, (error) => {
              callback(error);
              fileRemoved.resolve(error);
            });
          },
        };
      },
      (request) => {
        let receivedBytes = 0;
        request.on("data", (chunk: Buffer) => {
          receivedBytes += chunk.length;
          if (receivedBytes === Buffer.byteLength(partialBody)) {
            // Notify after Multer has parsed every sent byte, including the file
            // boundary. The filename callback remains gated until after abort.
            setImmediate(() => bodyParsed.resolve(undefined));
          }
        });
        // Let Multer's pipe start the flow so observing bytes cannot consume
        // them before its asynchronous interceptor has attached the parser.
        request.pause();
      },
    );
    const partialBody = [
      "--abort-fixture",
      'Content-Disposition: form-data; name="document"; filename="fixture.txt"',
      "Content-Type: text/plain",
      "",
      "fixture-body",
      "--abort-fixture",
      'Content-Disposition: form-data; name="pending"',
      "",
      "",
    ].join("\r\n");
    const request = httpRequest(`${created.origin}/api/v1/security-fixture/upload`, {
      method: "POST",
      headers: {
        "content-type": "multipart/form-data; boundary=abort-fixture",
        "content-length": Buffer.byteLength(partialBody) + 100,
      },
    });
    const clientError = deferred<Error & { code?: string }>();
    request.once("error", (error) => clientError.resolve(error));
    try {
      request.write(partialBody);
      await Promise.all([filenameEntered.promise, bodyParsed.promise]);
      request.destroy();
      await requestAborted.promise;
      expect(await readdir(created.directory)).toEqual([]);
      expect(releaseFilename).toBeDefined();
      releaseFilename?.();
      const writtenFile = await storageFinished.promise;
      expect(writtenFile).toMatchObject({ path: join(created.directory, "aborted.txt"), size: 12 });
      expect(await fileRemoved.promise).toBeNull();
      expect(removedPaths).toEqual([join(created.directory, "aborted.txt")]);
      expect(await readdir(created.directory)).toEqual([]);
      expect(created.completedUploads()).toBe(0);
      expect((await clientError.promise).code).toBe("ECONNRESET");
      const healthy = await fetch(`${created.origin}/api/v1/security-fixture/client-ip`);
      expect(healthy.status).toBe(200);
    } finally {
      request.destroy();
      releaseFilename?.();
    }
  });

  it("preserves ordinary JSON request limits", async () => {
    const created = await fixture();
    const accepted = await fetch(`${created.origin}/api/v1/security-fixture/echo`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "fixture" }),
    });
    expect(accepted.status).toBe(201);
    expect(await accepted.json()).toEqual({ message: "fixture" });
    const oversized = await fetch(`${created.origin}/api/v1/security-fixture/echo`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "a".repeat(100 * 1024) }),
    });
    // The existing ApiErrorFilter maps body-parser's size error to HTTP 500
    // under both adapter versions. Preserve that mapping and prove the body
    // is rejected before the controller; changing it is outside this task.
    expect(oversized.status).toBe(500);
    expect(await oversized.json()).toMatchObject({ error: { code: "INTERNAL_ERROR" } });
    expect(created.completedJsonRequests()).toBe(1);
  });

  it("preserves non-production documentation exposure and semantic JSON/YAML schemas", async () => {
    const created = await fixture();
    const jsonResponse = await fetch(`${created.origin}/api/v1/docs-json`);
    const yamlResponse = await fetch(`${created.origin}/api/v1/docs-yaml`);
    expect(jsonResponse.status).toBe(200);
    expect(yamlResponse.status).toBe(200);
    const document: unknown = await jsonResponse.json();
    expect(document).toEqual(JSON.parse(JSON.stringify(created.document)));
    expect(yaml.load(await yamlResponse.text())).toEqual(document);
    expect(
      created.document.paths["/api/v1/security-fixture/echo"]?.post?.requestBody,
    ).toMatchObject({
      content: {
        "application/json": {
          schema: { properties: { message: { type: "string" } }, required: ["message"] },
        },
      },
    });
    expect(Object.keys(created.document.components?.securitySchemes ?? {}).sort()).toEqual([
      "admin",
      "support",
      "trader",
    ]);
  });

  it("keeps Swagger UI, JSON, YAML and initialization routes disabled in production", async () => {
    const created = await fixture({ appEnv: "production" });
    for (const path of ["docs", "docs-json", "docs-yaml", "docs/swagger-ui-init.js"]) {
      const response = await fetch(`${created.origin}/api/v1/${path}`);
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ error: { code: "REQUEST_FAILED" } });
    }
    expect((await fetch(`${created.origin}/api/v1/security-fixture/client-ip`)).status).toBe(200);
  });
});
