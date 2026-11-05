import "reflect-metadata";
import { Module, type INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { loadApiConfig } from "@propfirm/config/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiErrorFilter } from "../../../platform/http/api-error.filter.js";
import { AUTH_COOKIES } from "../../../platform/security/auth-surface.js";
import { AdminAuthService } from "../../auth/admin/index.js";
import { FraudScanService } from "../../fraud/index.js";
import { PayoutProceedService } from "../application/payout-proceed-service.js";
import {
  DrizzleCompetitionPrizePayoutService,
  DrizzleUniversalPayoutService,
} from "../infrastructure/index.js";
import { AdminPayoutApiController } from "./payout-api.controller.js";

// Real HTTP parsing, CSRF, surface checks and strict request validation; financial effects are
// exercised separately by the service's PostgreSQL suite. These doubles issue no credentials.
const config = loadApiConfig();
const payoutId = "80000000-0000-4000-8000-000000000001";
const principal = {
  subjectId: "80000000-0000-4000-8000-000000000002",
  sessionId: "fixture",
  surface: "ADMIN",
  role: "ADMIN",
  tokenVersion: 1n,
};
const service = { proceed: vi.fn(), preview: vi.fn() };
const auth = {
  authenticate: vi.fn(),
  authorize: vi.fn(),
  rateLimit: vi.fn(),
  consumeReauthProof: vi.fn(),
};

@Module({
  controllers: [AdminPayoutApiController],
  providers: [
    { provide: DrizzleUniversalPayoutService, useValue: {} },
    { provide: DrizzleCompetitionPrizePayoutService, useValue: {} },
    { provide: AdminAuthService, useValue: auth },
    { provide: FraudScanService, useValue: {} },
    { provide: PayoutProceedService, useValue: service },
  ],
})
class HttpHost {}

describe("Proceed HTTP authorization and strict contract (PXH)", () => {
  let app: INestApplication;
  let origin: string;
  const csrf = "a".repeat(32);
  const body = {
    expectedPayoutVersion: "3",
    expectedLifecycleVersion: "9",
    reason: "Reviewed payout and current holds",
  };
  beforeAll(async () => {
    app = await NestFactory.create(HttpHost, { logger: false });
    app.useGlobalFilters(new ApiErrorFilter());
    await app.listen(0, "127.0.0.1");
    origin = await app.getUrl();
  });
  afterAll(async () => {
    await app?.close();
  });
  beforeEach(() => {
    vi.resetAllMocks();
    auth.authenticate.mockResolvedValue(principal);
    auth.authorize.mockResolvedValue(undefined);
    auth.rateLimit.mockResolvedValue(undefined);
    auth.consumeReauthProof.mockImplementation((proof: string, _actor: unknown, scope: string) => {
      if (proof !== "valid-proof" || scope !== "PAYOUT_PROCEED")
        throw new Error("ADMIN_REAUTH_PROOF_INVALID");
      return Promise.resolve(undefined);
    });
    service.proceed.mockResolvedValue({
      authorizationId: "fixture-authorization",
      replayed: false,
    });
    service.preview.mockResolvedValue({ blockers: ["PAYOUT_PROCEED_OTHER_HOLD"], facts: null });
  });
  function send(
    options: { method?: string; headers?: Record<string, string>; payload?: unknown } = {},
  ) {
    return fetch(
      `${origin}/${options.method === "GET" ? `admin/payouts/${payoutId}/proceed-preview` : `admin/payouts/${payoutId}/proceed`}`,
      {
        method: options.method ?? "POST",
        headers: {
          "content-type": "application/json",
          origin: config.corsAllowedOrigins[0]!,
          cookie: `${AUTH_COOKIES.ADMIN.access}=fixture; ${config.cookies.csrfCookieName}=${csrf}`,
          "x-csrf-token": csrf,
          "x-admin-reauth-proof": "valid-proof",
          "idempotency-key": "proceed-fixture",
          ...options.headers,
        },
        ...(options.method === "GET" ? {} : { body: JSON.stringify(options.payload ?? body) }),
      },
    );
  }
  it("PXH-1 accepts exact version strings only after scoped permission and proof", async () => {
    expect((await send()).status).toBe(201);
    expect(auth.authorize).toHaveBeenCalledWith(principal, "PAYOUTS_PROCEED");
    expect(auth.consumeReauthProof).toHaveBeenCalledWith(
      "valid-proof",
      principal,
      "PAYOUT_PROCEED",
    );
    expect(service.proceed).toHaveBeenCalledWith({
      ...body,
      expectedPayoutVersion: 3n,
      expectedLifecycleVersion: 9n,
      payoutId,
      adminId: principal.subjectId,
      idempotencyKey: "proceed-fixture",
    });
  });
  it.each(["", "wrong-scope"])(
    "PXH-2 rejects missing/foreign reauthentication %s",
    async (proof) => {
      expect(
        (await send({ headers: { "x-admin-reauth-proof": proof } })).status,
      ).toBeGreaterThanOrEqual(400);
      expect(service.proceed).not.toHaveBeenCalled();
    },
  );
  it("PXH-3 refuses missing permission before consuming the proof", async () => {
    auth.authorize.mockRejectedValue(new Error("ADMIN_PERMISSION_DENIED"));
    expect((await send()).status).toBe(403);
    expect(auth.consumeReauthProof).not.toHaveBeenCalled();
    expect(service.proceed).not.toHaveBeenCalled();
  });
  it.each(["TRADER", "SUPPORT_AGENT"])("PXH-4 rejects foreign surface %s", async (role) => {
    auth.authenticate.mockResolvedValue({ ...principal, surface: role, role });
    expect((await send()).status).toBe(403);
    expect(service.proceed).not.toHaveBeenCalled();
  });
  it("PXH-5 rejects CSRF before authentication or effects", async () => {
    expect((await send({ headers: { "x-csrf-token": "wrong" } })).status).toBe(403);
    expect(auth.authenticate).not.toHaveBeenCalled();
    expect(service.proceed).not.toHaveBeenCalled();
  });
  it("PXH-6 refuses an absent idempotency key", async () => {
    expect((await send({ headers: { "idempotency-key": "" } })).status).toBe(400);
    expect(service.proceed).not.toHaveBeenCalled();
  });
  it("PXH-7 applies the independent rate limit before proof consumption", async () => {
    auth.rateLimit.mockRejectedValue(new Error("RATE_LIMITED"));
    expect((await send()).status).toBe(429);
    expect(auth.consumeReauthProof).not.toHaveBeenCalled();
    expect(service.proceed).not.toHaveBeenCalled();
  });
  it.each([
    { ...body, amount: "100" },
    { ...body, expectedPayoutVersion: 3 },
    { ...body, reason: "x" },
  ])(
    "PXH-8 refuses unsupported financial fields, numeric versions or invalid reason",
    async (payload) => {
      expect((await send({ payload })).status).toBe(400);
      expect(service.proceed).not.toHaveBeenCalled();
    },
  );
  it("PXH-9 preview is advisory and calls no mutation or reauthentication", async () => {
    expect((await send({ method: "GET" })).status).toBe(200);
    expect(auth.authorize).toHaveBeenCalledWith(principal, "PAYOUTS_READ");
    expect(service.preview).toHaveBeenCalledWith(payoutId);
    expect(service.proceed).not.toHaveBeenCalled();
    expect(auth.consumeReauthProof).not.toHaveBeenCalled();
  });
});
