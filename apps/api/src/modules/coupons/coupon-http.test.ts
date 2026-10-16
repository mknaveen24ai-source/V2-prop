import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { Module, type INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { beforeAll, afterAll, beforeEach, describe, it, expect, vi } from "vitest";
vi.mock("@propfirm/config/server", () => ({
  loadApiConfig: () => ({
    corsAllowedOrigins: ["http://localhost:3001"],
    cookies: { csrfCookieName: "pf_csrf" },
  }),
}));
import { ApiErrorFilter } from "../../platform/http/api-error.filter.js";
import { AdminAuthService, AdminAuthorizationError } from "../auth/admin/index.js";
import { AdminCouponController } from "./admin-coupon.controller.js";
import { CouponService } from "./coupon-service.js";
const actor = randomUUID(),
  id = randomUUID();
let role = "SUPER_ADMIN";
const auth = {
  authenticate: vi.fn(() =>
    Promise.resolve({
      surface: "ADMIN",
      subjectId: actor,
      role,
      sessionId: "session",
    }),
  ),
  authorize: vi.fn(() => Promise.resolve()),
  authorizeSuperAdmin: vi.fn((p: { role: string }) => {
    if (p.role !== "SUPER_ADMIN") throw new AdminAuthorizationError("Denied");
  }),
  consumeReauthProof: vi.fn((proof: string) =>
    proof === "valid" ? Promise.resolve() : Promise.reject(new Error("ADMIN_REAUTH_PROOF_INVALID")),
  ),
};
const service = {
  write: vi.fn(() => Promise.resolve({ id })),
  estimate: vi.fn(() => Promise.resolve([{ free: true }])),
  list: vi.fn(() => Promise.resolve({ items: [], total: 0 })),
  detail: vi.fn(),
  history: vi.fn(),
};
@Module({
  controllers: [AdminCouponController],
  providers: [
    { provide: AdminAuthService, useValue: auth },
    { provide: CouponService, useValue: service },
  ],
})
class Fixture {}
const input = {
  code: "FREE100",
  campaignName: "Synthetic test",
  description: "",
  discountType: "PERCENTAGE",
  discountValue: "100",
  active: true,
  draft: false,
  weeklyPeriodStart: "2026-10-19T00:00:00Z",
  startsAt: "2026-10-17T00:00:00Z",
  expiresAt: "2026-10-19T00:00:00Z",
  globalUsageLimit: 1,
  budget: null,
  terms: {
    productIds: [],
    accountSizes: [],
    allActiveProducts: true,
    purposes: ["SUBSCRIPTION_PURCHASE"],
    firstPurchaseOnly: false,
    customerIds: [],
  },
  reason: "Synthetic HTTP test",
};
const csrf = "a".repeat(32),
  headers = {
    "content-type": "application/json",
    cookie: `pf_admin_access=admin; pf_csrf=${csrf}`,
    origin: "http://localhost:3001",
    "x-csrf-token": csrf,
    "x-admin-reauth-proof": "valid",
  };
describe("COUPON001 Admin HTTP security", () => {
  let app: INestApplication, url: string;
  beforeAll(async () => {
    app = await NestFactory.create(Fixture, { logger: false, abortOnError: false });
    app.setGlobalPrefix("api/v1");
    app.useGlobalFilters(new ApiErrorFilter());
    await app.listen(0, "127.0.0.1");
    url = await app.getUrl();
  });
  afterAll(async () => {
    await app?.close();
  });
  beforeEach(() => {
    vi.clearAllMocks();
    role = "SUPER_ADMIN";
    auth.authorize.mockResolvedValue(undefined);
    service.estimate.mockResolvedValue([{ free: true }]);
  });
  const post = (body: unknown = input, h = headers) =>
    fetch(`${url}/api/v1/admin/coupons`, {
      method: "POST",
      headers: h,
      body: JSON.stringify(body),
    });
  it("binds free approval to the authenticated Super Admin and consumes the correct proof", async () => {
    expect((await post()).status).toBe(201);
    expect(auth.consumeReauthProof).toHaveBeenCalledWith(
      "valid",
      expect.objectContaining({ subjectId: actor }),
      "COUPON_FREE_GRANT",
    );
    expect(service.write).toHaveBeenCalledWith(input, actor, true, undefined);
  });
  it("uses a distinct privileged scope for free funded unlock", async () => {
    expect(
      (await post({ ...input, terms: { ...input.terms, purposes: ["FUNDED_UNLOCK"] } })).status,
    ).toBe(201);
    expect(auth.consumeReauthProof).toHaveBeenCalledWith(
      "valid",
      expect.anything(),
      "COUPON_FUNDED_UNLOCK",
    );
  });
  it("rejects role spoofing and performs no write", async () => {
    role = "ADMIN";
    expect((await post({ ...input, role: "SUPER_ADMIN" })).status).toBe(400);
    expect(service.write).not.toHaveBeenCalled();
    expect((await post()).status).toBe(403);
    expect(service.write).not.toHaveBeenCalled();
  });
  it("rejects missing/invalid proof", async () => {
    expect((await post(input, { ...headers, "x-admin-reauth-proof": "invalid" })).status).toBe(401);
    expect(service.write).not.toHaveBeenCalled();
  });
  it.each([
    { ...headers, origin: "https://untrusted.test" },
    { ...headers, "x-csrf-token": "wrong" },
  ])("rejects Origin or CSRF violations", async (h) => {
    expect((await post(input, h)).status).toBe(403);
    expect(service.write).not.toHaveBeenCalled();
  });
  it("rejects foreign credentials before reading campaign data", async () => {
    const r = await fetch(`${url}/api/v1/admin/coupons`, {
      headers: { cookie: "pf_trader_access=admin" },
    });
    expect(r.status).toBe(401);
    expect(service.list).not.toHaveBeenCalled();
  });
  it("enforces permissions before reads or writes", async () => {
    auth.authorize.mockRejectedValue(new AdminAuthorizationError("Denied"));
    expect((await post()).status).toBe(403);
    expect(service.write).not.toHaveBeenCalled();
  });
  it("allows ordinary partial campaigns through existing PRODUCTS_MANAGE permission", async () => {
    role = "ADMIN";
    service.estimate.mockResolvedValue([{ free: false }]);
    const body = { ...input, discountValue: "25" };
    expect((await post(body)).status).toBe(201);
    expect(auth.consumeReauthProof).not.toHaveBeenCalled();
    expect(auth.authorize).toHaveBeenCalledWith(expect.anything(), "PRODUCTS_MANAGE");
  });
});
