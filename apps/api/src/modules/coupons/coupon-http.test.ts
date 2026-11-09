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
const campaign = {
  discount_type: "PERCENTAGE",
  discount_value: "100",
  terms: {
    productIds: [],
    accountSizes: [],
    allActiveProducts: true,
    purposes: ["SUBSCRIPTION_PURCHASE"],
    firstPurchaseOnly: false,
    customerIds: [],
  },
};
const service = {
  deactivateCalendarCampaign: vi.fn(() => Promise.resolve({ id })),
  estimate: vi.fn(() => Promise.resolve([{ free: true }])),
  list: vi.fn(() => Promise.resolve({ items: [], total: 0 })),
  detail: vi.fn(() => Promise.resolve({ campaign })),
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
const input = { version: "3", reason: "Synthetic HTTP test" };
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
    service.detail.mockResolvedValue({ campaign });
    service.estimate.mockResolvedValue([{ free: true }]);
  });
  const post = (
    body: unknown = input,
    h: Record<string, string> = headers,
    path = `/${id}/deactivate`,
  ) =>
    fetch(`${url}/api/v1/admin/coupons${path}`, {
      method: "POST",
      headers: h,
      body: JSON.stringify(body),
    });
  it("deactivates a calendar campaign as the authenticated admin, version-fenced", async () => {
    expect((await post()).status).toBe(201);
    expect(service.deactivateCalendarCampaign).toHaveBeenCalledWith(id, input, actor);
    expect(auth.authorize).toHaveBeenCalledWith(expect.anything(), "PRODUCTS_MANAGE");
  });
  it("binds a free campaign's deactivation to the Super Admin and consumes the COUPON_FREE_GRANT proof", async () => {
    expect((await post()).status).toBe(201);
    expect(auth.authorizeSuperAdmin).toHaveBeenCalledTimes(1);
    expect(auth.consumeReauthProof).toHaveBeenCalledWith(
      "valid",
      expect.objectContaining({ subjectId: actor }),
      "COUPON_FREE_GRANT",
    );
    expect(service.deactivateCalendarCampaign).toHaveBeenCalledWith(id, input, actor);
  });
  it("treats a campaign whose estimate prices a product at zero as free, and a stored FUNDED_UNLOCK one too", async () => {
    service.detail.mockResolvedValue({
      campaign: {
        discount_type: "FIXED",
        discount_value: "999.00000000",
        terms: { ...campaign.terms, purposes: ["FUNDED_UNLOCK"] },
      },
    });
    role = "ADMIN";
    expect((await post()).status).toBe(403);
    expect(service.estimate).toHaveBeenCalledWith(
      expect.objectContaining({ terms: expect.objectContaining({ purposes: [] }) as unknown }),
    );
    role = "SUPER_ADMIN";
    expect((await post()).status).toBe(201);
    expect(auth.consumeReauthProof).toHaveBeenCalledWith(
      "valid",
      expect.anything(),
      "COUPON_FREE_GRANT",
    );
  });
  it("refuses a free campaign's deactivation for PRODUCTS_MANAGE without Super Admin, with no write and no proof spent", async () => {
    role = "ADMIN";
    expect((await post()).status).toBe(403);
    expect(auth.consumeReauthProof).not.toHaveBeenCalled();
    expect(service.deactivateCalendarCampaign).not.toHaveBeenCalled();
  });
  it("refuses a free campaign's deactivation without or with an invalid proof, with no write", async () => {
    const noProof: Record<string, string> = { ...headers };
    delete noProof["x-admin-reauth-proof"];
    const missing = await post(input, noProof);
    expect(missing.status).toBeGreaterThanOrEqual(400);
    expect(((await missing.json()) as { error: { code: string } }).error.code).toBe(
      "ADMIN_REAUTH_PROOF_REQUIRED",
    );
    expect((await post(input, { ...headers, "x-admin-reauth-proof": "invalid" })).status).toBe(401);
    expect(service.deactivateCalendarCampaign).not.toHaveBeenCalled();
  });
  it("lets PRODUCTS_MANAGE alone deactivate a non-free campaign without a proof", async () => {
    service.detail.mockResolvedValue({
      campaign: { ...campaign, discount_value: "10" },
    });
    service.estimate.mockResolvedValue([{ free: false }]);
    role = "ADMIN";
    const noProof: Record<string, string> = { ...headers };
    delete noProof["x-admin-reauth-proof"];
    expect((await post(input, noProof)).status).toBe(201);
    expect(auth.authorizeSuperAdmin).not.toHaveBeenCalled();
    expect(auth.consumeReauthProof).not.toHaveBeenCalled();
    expect(service.deactivateCalendarCampaign).toHaveBeenCalledWith(id, input, actor);
  });
  it("registers no create, edit, activate or duplicate route (Phase 10 retirement)", async () => {
    expect((await post(input, headers, "")).status).toBe(404);
    expect((await post(input, headers, `/${id}/activate`)).status).toBe(404);
    expect((await post(input, headers, `/${id}/duplicate`)).status).toBe(404);
    const patch = await fetch(`${url}/api/v1/admin/coupons/${id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify(input),
    });
    expect(patch.status).toBe(404);
    expect(service.deactivateCalendarCampaign).not.toHaveBeenCalled();
  });
  it("rejects a spoofed body and performs no write", async () => {
    expect((await post({ ...input, role: "SUPER_ADMIN" })).status).toBe(400);
    expect(service.deactivateCalendarCampaign).not.toHaveBeenCalled();
  });
  it.each([
    { ...headers, origin: "https://untrusted.test" },
    { ...headers, "x-csrf-token": "wrong" },
  ])("rejects Origin or CSRF violations", async (h) => {
    expect((await post(input, h)).status).toBe(403);
    expect(service.deactivateCalendarCampaign).not.toHaveBeenCalled();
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
    expect(service.deactivateCalendarCampaign).not.toHaveBeenCalled();
  });
});
