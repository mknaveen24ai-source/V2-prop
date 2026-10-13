import { loadApiConfig } from "@propfirm/config/server";
import "reflect-metadata";
import { Module, type INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { beforeAll, afterAll, beforeEach, describe, it, expect, vi } from "vitest";
import { ApiErrorFilter } from "../../platform/http/api-error.filter.js";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { TraderAuthService } from "../auth/trader/index.js";
import { AdminAuthService } from "../auth/admin/index.js";
import { BillingReadService } from "./billing-read-service.js";
import { BillingViewsController } from "./billing-views.controller.js";
import { AdminBillingController } from "./admin-billing.controller.js";
const query = vi.fn((sql: string) =>
  Promise.resolve({
    rows: sql.includes(" AS at") ? [{ at: new Date("2026-10-13T12:00:00Z") }] : [],
    rowCount: 1,
  }),
);
const clients = {
  database: { pool: { connect: () => Promise.resolve({ query, release: () => undefined }) } },
};
const reads = {
  dashboard: vi.fn().mockResolvedValue({ subscriptions: [] }),
  affiliate: vi.fn().mockResolvedValue({ commissions: [] }),
  admin: vi.fn().mockResolvedValue({ schedules: [] }),
};
const trader = {
  authenticate: vi.fn((v: string) =>
    v === "trader"
      ? Promise.resolve({ subjectId: "owned-user" })
      : Promise.reject(new Error("AUTHENTICATION_REQUIRED")),
  ),
};
const admin = {
  authenticate: vi.fn((v: string) =>
    v === "admin"
      ? Promise.resolve({ subjectId: "owned-admin", surface: "ADMIN", role: "ADMIN" })
      : Promise.reject(new Error("AUTHENTICATION_REQUIRED")),
  ),
  authorize: vi.fn((principal: unknown, permission: string) => {
    void principal;
    void permission;
    return Promise.resolve(undefined);
  }),
};
@Module({
  controllers: [BillingViewsController, AdminBillingController],
  providers: [
    { provide: BillingReadService, useValue: reads },
    { provide: TraderAuthService, useValue: trader },
    { provide: AdminAuthService, useValue: admin },
    { provide: RuntimeClients, useValue: clients },
  ],
})
class Fixture {}
describe("billing view HTTP ownership and role boundaries", () => {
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
    admin.authorize.mockResolvedValue(undefined);
  });
  it.each(["dashboard", "affiliate"])(
    "binds trader %s to the authenticated owner",
    async (route) => {
      const r = await fetch(`${url}/api/v1/billing/${route}`, {
        headers: { cookie: "pf_trader_access=trader" },
      });
      expect(r.status).toBe(200);
      expect(reads[route as "dashboard" | "affiliate"]).toHaveBeenCalledWith("owned-user", 0);
    },
  );
  it.each(["", "pf_admin_access=admin", "pf_support_access=support", "pf_trader_access=admin"])(
    "rejects foreign/missing credentials %s",
    async (cookie) => {
      const r = await fetch(`${url}/api/v1/billing/dashboard`, { headers: { cookie } });
      expect(r.status).toBe(401);
      expect(reads.dashboard).not.toHaveBeenCalled();
    },
  );
  it("authorizes all admin read capabilities and preserves the response envelope", async () => {
    const r = await fetch(`${url}/api/v1/admin/billing`, {
      headers: { cookie: "pf_admin_access=admin" },
    });
    expect(r.status).toBe(200);
    expect(admin.authorize.mock.calls.map((c) => c[1])).toEqual([
      "PAYMENTS_READ",
      "PRODUCTS_READ",
      "ACCOUNT_OPERATIONS_READ",
    ]);
    expect(await r.json()).toMatchObject({
      data: { schedules: [] },
      meta: { requestId: "unknown" },
    });
  });
  it.each(["PAYMENTS_READ", "PRODUCTS_READ", "ACCOUNT_OPERATIONS_READ"])(
    "denies admin view without %s",
    async (permission) => {
      admin.authorize.mockImplementation((principal, p) => {
        void principal;
        if (p === permission)
          return Promise.reject(
            Object.assign(new Error("Denied"), { code: "ADMIN_PERMISSION_DENIED" }),
          );
        return Promise.resolve(undefined);
      });
      const r = await fetch(`${url}/api/v1/admin/billing`, {
        headers: { cookie: "pf_admin_access=admin" },
      });
      expect(r.status).toBe(403);
      expect(reads.admin).not.toHaveBeenCalled();
    },
  );
  const schedule = {
    symbol: "EURUSD",
    timeZone: "UTC",
    authority: "AUTHORIZED TEST FIXTURE",
    reference: "Synthetic broker source",
    verifiedAt: "2026-10-13T10:00:00Z",
    validFrom: "2026-10-12T00:00:00Z",
    validUntil: "2026-10-19T00:00:00Z",
    suspended: false,
    sessions: [
      { opensAt: "2026-10-12T00:00:00Z", closesAt: "2026-10-16T20:00:00Z", fridayClose: true },
    ],
    reason: "Authorized fixture publication",
  };
  const config = loadApiConfig(),
    csrf = "cccccccccccccccccccccccccccccccc";
  const headers = {
    cookie: `pf_admin_access=admin; ${config.cookies.csrfCookieName}=${csrf}`,
    origin: config.corsAllowedOrigins[0]!,
    "x-csrf-token": csrf,
    "content-type": "application/json",
  };
  const publish = (body: unknown, h = headers) =>
    fetch(`${url}/api/v1/admin/billing/schedules`, {
      method: "POST",
      headers: h,
      body: JSON.stringify(body),
    });
  it("publishes only validated authorized dated schedules with immutable provenance and audit evidence", async () => {
    query.mockClear();
    const r = await publish(schedule);
    expect(r.status).toBe(201);
    expect(admin.authorize).toHaveBeenCalledWith(expect.anything(), "PRODUCTS_MANAGE");
    expect(query.mock.calls.some(([sql]) => sql.includes("INSERT INTO rule_audit_history"))).toBe(
      true,
    );
    expect(
      query.mock.calls.some(([sql]) => sql.includes("INSERT INTO instrument_session_schedules")),
    ).toBe(true);
  });
  it.each([
    { ...schedule, symbol: "BTCUSD" },
    { ...schedule, timeZone: "Invented/Zone" },
    { ...schedule, approvedBy: "spoofed" },
    { ...schedule, sessions: [{ ...schedule.sessions[0]!, fridayClose: false }] },
  ])("rejects invalid or unsupported schedule %#", async (input) => {
    query.mockClear();
    expect((await publish(input)).status).not.toBe(201);
    expect(query.mock.calls.some(([sql]) => sql.includes("INSERT"))).toBe(false);
  });
  it("requires origin and CSRF for schedule publication", async () => {
    query.mockClear();
    expect((await publish(schedule, { ...headers, "x-csrf-token": "bad" })).status).toBe(403);
    expect(query.mock.calls.some(([sql]) => sql.includes("INSERT"))).toBe(false);
  });
  it("does not expose any unrestricted billing override or risk reset", async () => {
    for (const path of ["unlock", "risk/reset", "subscriptions/override"]) {
      const r = await fetch(`${url}/api/v1/admin/billing/${path}`, {
        method: "POST",
        headers: { cookie: "pf_admin_access=admin", "content-type": "application/json" },
        body: "{}",
      });
      expect(r.status).toBe(404);
    }
  });
});
