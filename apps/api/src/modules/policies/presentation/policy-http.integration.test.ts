import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { Controller, Get, Module, type INestApplication } from "@nestjs/common";
import { APP_GUARD, NestFactory } from "@nestjs/core";
import { loadApiConfig } from "@propfirm/config/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiErrorFilter } from "../../../platform/http/api-error.filter.js";
import { AUTH_COOKIES } from "../../../platform/security/auth-surface.js";
import { AdminAuthService } from "../../auth/admin/index.js";
import { TraderAuthService } from "../../auth/trader/index.js";
import { PolicyService } from "../application/index.js";
import { acceptanceRequired, policyError } from "../domain/index.js";
import { AdminPolicyApiController } from "./admin-policy-api.controller.js";
import {
  PolicyAcceptanceGuard,
  isPolicyGuardExempt,
  policyRouteRoot,
} from "./policy-acceptance.guard.js";
import { createPolicyDraftSchema } from "./policy-api.schemas.js";
import { PublicPolicyApiController } from "./public-policy-api.controller.js";
import { TraderPolicyApiController } from "./trader-policy-api.controller.js";

const USER_ID = randomUUID();
const ADMIN_ID = randomUUID();
const DOCUMENT_ID = randomUUID();
const config = loadApiConfig();
const CSRF = "c".repeat(32);

/** One `GET /<root>/probe` per first path segment, standing in for the real trader routes. */
function probe(root: string) {
  @Controller(root)
  class Probe {
    @Get("probe")
    get() {
      return { data: root };
    }
  }
  return Probe;
}
const BLOCKED_ROOTS = [
  "trading",
  "billing",
  "payouts",
  "kyc",
  "funded",
  "competitions",
  "support",
  "realtime",
  "challenges",
  "challenge-orders",
  "challenge-checkouts",
];
const OPEN_ROOTS = [
  "auth",
  "privacy",
  "data-export",
  "data-exports",
  "admin/users",
  "support-agent",
  "internal/payouts",
  "webhooks",
  "health",
];

const policies = {
  assertNothingOutstanding: vi.fn(() => Promise.reject(acceptanceRequired())),
  pageView: vi.fn((type: string) => Promise.resolve({ documentType: type })),
  version: vi.fn((_type: string, version: string) =>
    Promise.resolve(version === "v1" ? { version } : null),
  ),
  traderStatus: vi.fn(() => Promise.resolve({ required: [], outstanding: [], blocked: false })),
  acceptCurrent: vi.fn(() => Promise.resolve({ required: [], outstanding: [], blocked: false })),
  adminList: vi.fn(() => Promise.resolve([])),
  adminGet: vi.fn(() => Promise.resolve({ id: DOCUMENT_ID })),
  createDraft: vi.fn((input: { version: string }) =>
    Promise.resolve({ id: DOCUMENT_ID, ...input }),
  ),
  discardDraft: vi.fn((id: string) => Promise.resolve({ id, discarded: true })),
  publish: vi.fn((input: { id: string }) => Promise.resolve({ id: input.id })),
};
const traderAuth = {
  tokenSubject: vi.fn((token: string) =>
    Promise.resolve(token === "trader-valid" ? USER_ID : null),
  ),
  authenticate: vi.fn((token: string) =>
    token === "trader-valid"
      ? Promise.resolve({ subjectId: USER_ID })
      : Promise.reject(new Error("AUTHENTICATION_REQUIRED")),
  ),
  rateLimitRequest: vi.fn(() => Promise.resolve()),
};
const adminAuth = {
  authenticate: vi.fn((token: string) =>
    token === "admin-valid"
      ? Promise.resolve({ subjectId: ADMIN_ID, surface: "ADMIN", role: "ADMIN" })
      : Promise.reject(new Error("AUTHENTICATION_REQUIRED")),
  ),
  authorize: vi.fn<(...args: unknown[]) => Promise<void>>(() => Promise.resolve()),
};

@Module({
  controllers: [
    PublicPolicyApiController,
    TraderPolicyApiController,
    AdminPolicyApiController,
    ...[...BLOCKED_ROOTS, ...OPEN_ROOTS].map(probe),
  ],
  providers: [
    { provide: PolicyService, useValue: policies },
    { provide: TraderAuthService, useValue: traderAuth },
    { provide: AdminAuthService, useValue: adminAuth },
    { provide: APP_GUARD, useClass: PolicyAcceptanceGuard },
  ],
})
class PolicyHttpFixture {}

describe("policy acceptance guard routing (D-09)", () => {
  it.each([
    ["/api/v1/privacy/export", "privacy"],
    ["/api/v1/privacy/export?format=json", "privacy"],
    ["/api/v1/PRIVACY/export", "privacy"],
    ["/api/v1/trading/orders", "trading"],
    // A doubled slash yields no root, which is not exempt: the guard fails closed.
    ["/api/v1//privacy/export", ""],
    ["/me/policies", "me"],
    ["", ""],
  ])("takes the first segment of %s as %s", (url, root) => {
    expect(policyRouteRoot(url)).toBe(root);
  });

  it("exempts exactly the allowlist and the non-trader surfaces", () => {
    for (const root of [...OPEN_ROOTS, "me/policies", "policies/TERMS"]) {
      expect(isPolicyGuardExempt(`/api/v1/${root}/x`), root).toBe(true);
    }
    for (const root of BLOCKED_ROOTS) {
      expect(isPolicyGuardExempt(`/api/v1/${root}/x`), root).toBe(false);
    }
    // Look-alikes of an exempt root are not exempt.
    for (const root of ["privacyx", "authz", "meow", "admins", "internals", "healthz"]) {
      expect(isPolicyGuardExempt(`/api/v1/${root}/x`), root).toBe(false);
    }
  });
});

describe("policy HTTP boundaries", () => {
  let app: INestApplication;
  let url: string;
  const trader = `${AUTH_COOKIES.TRADER.access}=trader-valid; ${config.cookies.csrfCookieName}=${CSRF}`;
  const admin = `${AUTH_COOKIES.ADMIN.access}=admin-valid; ${config.cookies.csrfCookieName}=${CSRF}`;
  const mutation = (cookie: string) => ({
    "content-type": "application/json",
    cookie,
    origin: config.corsAllowedOrigins[0]!,
    "x-csrf-token": CSRF,
  });

  beforeAll(async () => {
    app = await NestFactory.create(PolicyHttpFixture, { logger: false, abortOnError: false });
    app.setGlobalPrefix("api/v1");
    app.useGlobalFilters(new ApiErrorFilter());
    await app.listen(0, "127.0.0.1");
    url = await app.getUrl();
  });
  afterAll(async () => {
    if (app) await app.close();
  });
  beforeEach(() => vi.clearAllMocks());

  const get = (path: string, cookie?: string) =>
    fetch(`${url}/api/v1${path}`, cookie === undefined ? {} : { headers: { cookie } });
  const send = (method: string, path: string, body: unknown, headers: Record<string, string>) =>
    fetch(`${url}/api/v1${path}`, { method, headers, body: JSON.stringify(body) });
  const codeOf = async (response: Response) =>
    ((await response.json()) as { error: { code: string } }).error.code;

  describe("re-acceptance guard", () => {
    it.each(BLOCKED_ROOTS)(
      "refuses /%s for a trader with an outstanding version (403)",
      async (root) => {
        const response = await get(`/${root}/probe`, trader);
        expect(response.status).toBe(403);
        expect(await codeOf(response)).toBe("POLICY_ACCEPTANCE_REQUIRED");
        expect(policies.assertNothingOutstanding).toHaveBeenCalledWith(USER_ID);
      },
    );

    it.each(OPEN_ROOTS)(
      "never blocks /%s (export, auth and other surfaces stay reachable)",
      async (root) => {
        expect((await get(`/${root}/probe`, trader)).status).toBe(200);
        expect(policies.assertNothingOutstanding).not.toHaveBeenCalled();
      },
    );

    it("leaves a request with no or an invalid trader token to the controller's own 401", async () => {
      expect((await get("/trading/probe")).status).toBe(200);
      expect(
        (await get("/trading/probe", `${AUTH_COOKIES.TRADER.access}=expired-or-forged`)).status,
      ).toBe(200);
      expect(traderAuth.tokenSubject).toHaveBeenCalledTimes(1);
      expect(policies.assertNothingOutstanding).not.toHaveBeenCalled();
    });

    it("lets a trader with nothing outstanding through", async () => {
      policies.assertNothingOutstanding.mockResolvedValueOnce(undefined as never);
      expect((await get("/trading/probe", trader)).status).toBe(200);
    });

    it("does not treat an Admin cookie as a trader session", async () => {
      const response = await get("/trading/probe", admin);
      expect(response.status).toBe(200);
      expect(traderAuth.tokenSubject).not.toHaveBeenCalled();
    });
  });

  it("bounds a draft at the database limit (the 100 KB request limit applies first in production)", () => {
    const draft = { documentType: "TERMS", version: "v1", title: "Terms" };
    expect(
      createPolicyDraftSchema.safeParse({ ...draft, content: "x".repeat(200_000) }).success,
    ).toBe(true);
    expect(
      createPolicyDraftSchema.safeParse({ ...draft, content: "x".repeat(200_001) }).success,
    ).toBe(false);
  });

  describe("public pages", () => {
    it("serves a page without a session, uncached, in the standard envelope", async () => {
      const response = await get("/policies/TERMS");
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-cache");
      expect(await response.json()).toMatchObject({ data: { documentType: "TERMS" } });
      expect(policies.pageView).toHaveBeenCalledWith("TERMS");
    });

    it.each(["terms", "COOKIES", "TERMS%2F..", "refund-policy"])(
      "rejects the unknown document type %s",
      async (type) => {
        expect((await get(`/policies/${type}`)).status).toBeGreaterThanOrEqual(400);
        expect(policies.pageView).not.toHaveBeenCalled();
      },
    );

    it("serves a historical version and answers 404 POLICY_VERSION_NOT_FOUND otherwise", async () => {
      expect((await get("/policies/PRIVACY/versions/v1")).status).toBe(200);
      const missing = await get("/policies/PRIVACY/versions/v9");
      expect(missing.status).toBe(404);
      expect(await codeOf(missing)).toBe("POLICY_VERSION_NOT_FOUND");
      expect((await get("/policies/PRIVACY/versions/-bad")).status).toBe(400);
    });
  });

  describe("trader re-acceptance routes", () => {
    it("reads the status for the authenticated trader only, even while blocked", async () => {
      expect((await get("/me/policies")).status).toBe(401);
      expect((await get("/me/policies", trader)).status).toBe(200);
      expect(policies.traderStatus).toHaveBeenCalledWith(USER_ID);
      expect(policies.assertNothingOutstanding).not.toHaveBeenCalled();
    });

    it("accepts the shown documents with the trader's IP and user agent", async () => {
      const response = await send(
        "POST",
        "/me/policies/accept",
        { documentIds: [DOCUMENT_ID] },
        { ...mutation(trader), "user-agent": "accept-test-agent" },
      );
      expect(response.status).toBe(201);
      expect(policies.acceptCurrent).toHaveBeenCalledWith(USER_ID, [DOCUMENT_ID], {
        ip: expect.any(String) as string,
        userAgent: "accept-test-agent",
      });
      expect(traderAuth.rateLimitRequest).toHaveBeenCalledWith(
        "policy-accept",
        expect.any(String),
        USER_ID,
      );
    });

    it("requires CSRF, a trader session and a strict body", async () => {
      const body = { documentIds: [DOCUMENT_ID] };
      const wrongOrigin = { ...mutation(trader), origin: "https://attacker.test" };
      const noCsrf = { ...mutation(trader), "x-csrf-token": "wrong" };
      expect((await send("POST", "/me/policies/accept", body, wrongOrigin)).status).toBe(403);
      expect((await send("POST", "/me/policies/accept", body, noCsrf)).status).toBe(403);
      const anonymous = mutation(`${config.cookies.csrfCookieName}=${CSRF}`);
      expect((await send("POST", "/me/policies/accept", body, anonymous)).status).toBe(401);
      for (const invalid of [
        {},
        { documentIds: [] },
        { documentIds: ["not-a-uuid"] },
        { documentIds: [DOCUMENT_ID], userId: randomUUID() },
        { documentIds: Array.from({ length: 4 }, () => randomUUID()) },
      ]) {
        expect((await send("POST", "/me/policies/accept", invalid, mutation(trader))).status).toBe(
          400,
        );
      }
      expect(policies.acceptCurrent).not.toHaveBeenCalled();
    });

    it("reports a stale document as POLICY_DOCUMENT_NOT_CURRENT", async () => {
      policies.acceptCurrent.mockRejectedValueOnce(
        policyError(
          "POLICY_DOCUMENT_NOT_CURRENT",
          "Only the current version of each document can be accepted.",
        ),
      );
      const response = await send(
        "POST",
        "/me/policies/accept",
        { documentIds: [DOCUMENT_ID] },
        mutation(trader),
      );
      expect(await codeOf(response)).toBe("POLICY_DOCUMENT_NOT_CURRENT");
    });
  });

  describe("Admin policy management (POLICIES_MANAGE)", () => {
    const draft = {
      documentType: "TERMS",
      version: "2026-10",
      title: "Terms of Service",
      content: "Draft wording.",
    };

    it("rejects anonymous, trader and permission-less callers on every route", async () => {
      const calls: readonly (() => Promise<Response>)[] = [
        () => get("/admin/policies"),
        () => get(`/admin/policies/${DOCUMENT_ID}`),
        () => send("POST", "/admin/policies", draft, mutation(trader)),
        () => send("DELETE", `/admin/policies/${DOCUMENT_ID}`, {}, mutation(trader)),
        () => send("POST", `/admin/policies/${DOCUMENT_ID}/publish`, {}, mutation(trader)),
      ];
      for (const call of calls) expect((await call()).status).toBe(401);
      adminAuth.authorize.mockRejectedValue(
        Object.assign(new Error("Admin permission is denied"), { code: "ADMIN_PERMISSION_DENIED" }),
      );
      try {
        expect((await get("/admin/policies", admin)).status).toBe(403);
        expect((await send("POST", "/admin/policies", draft, mutation(admin))).status).toBe(403);
      } finally {
        adminAuth.authorize.mockReset();
        adminAuth.authorize.mockResolvedValue(undefined);
      }
      expect(policies.createDraft).not.toHaveBeenCalled();
    });

    it("checks POLICIES_MANAGE and CSRF, validates input and drafts as the Admin", async () => {
      expect((await get("/admin/policies?type=TERMS", admin)).status).toBe(200);
      expect(adminAuth.authorize).toHaveBeenCalledWith(
        expect.objectContaining({ subjectId: ADMIN_ID }),
        "POLICIES_MANAGE",
      );
      expect(policies.adminList).toHaveBeenCalledWith("TERMS");
      expect((await get("/admin/policies?type=BOGUS", admin)).status).toBe(400);
      expect((await get("/admin/policies/not-a-uuid", admin)).status).toBe(400);

      const noCsrf = { ...mutation(admin), "x-csrf-token": "wrong" };
      expect((await send("POST", "/admin/policies", draft, noCsrf)).status).toBe(403);
      for (const invalid of [
        { ...draft, version: "has space" },
        { ...draft, version: "legacy unversioned" },
        { ...draft, title: "" },
        { ...draft, content: "" },
        { ...draft, documentType: "COOKIES" },
        { ...draft, publishedAt: "2020-01-01T00:00:00.000Z" },
      ]) {
        const status = (await send("POST", "/admin/policies", invalid, mutation(admin))).status;
        expect(status, JSON.stringify(invalid).slice(0, 80)).toBe(400);
      }
      expect(policies.createDraft).not.toHaveBeenCalled();

      const created = await send("POST", "/admin/policies", draft, mutation(admin));
      expect(created.status).toBe(201);
      expect(policies.createDraft).toHaveBeenCalledWith({ ...draft, adminId: ADMIN_ID });
    });

    it("publishes with an optional effective date and discards drafts by id", async () => {
      const effectiveAt = "2026-12-01T00:00:00.000Z";
      expect(
        (
          await send(
            "POST",
            `/admin/policies/${DOCUMENT_ID}/publish`,
            { effectiveAt },
            mutation(admin),
          )
        ).status,
      ).toBe(201);
      expect(policies.publish).toHaveBeenCalledWith({
        id: DOCUMENT_ID,
        effectiveAt: new Date(effectiveAt),
      });
      expect(
        (
          await send(
            "POST",
            `/admin/policies/${DOCUMENT_ID}/publish`,
            { effectiveAt: "soon" },
            mutation(admin),
          )
        ).status,
      ).toBe(400);
      expect(
        (
          await send(
            "POST",
            `/admin/policies/${DOCUMENT_ID}/publish`,
            { force: true },
            mutation(admin),
          )
        ).status,
      ).toBe(400);
      expect(
        (await send("DELETE", `/admin/policies/${DOCUMENT_ID}`, {}, mutation(admin))).status,
      ).toBe(200);
      expect(policies.discardDraft).toHaveBeenCalledWith(DOCUMENT_ID);
    });
  });
});
