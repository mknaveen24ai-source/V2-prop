import { Module, type INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiErrorFilter } from "../../platform/http/api-error.filter.js";
import { AdminAuthService } from "../auth/admin/index.js";
import { TraderAuthService } from "../auth/trader/index.js";
import { AccountLifecycleReadService } from "./account-lifecycle-read.service.js";
import {
  AdminAccountLifecycleReadController,
  TraderAccountLifecycleReadController,
} from "./account-lifecycle-read.controller.js";
const owner = "11111111-1111-4111-8111-111111111111";
const account = "22222222-2222-4222-8222-222222222222";
const reads = { readOwned: vi.fn(), readOwnedMany: vi.fn(), readAdmin: vi.fn() };
const trader = { authenticate: vi.fn() };
const admin = { authenticate: vi.fn(), authorize: vi.fn() };
@Module({
  controllers: [AdminAccountLifecycleReadController, TraderAccountLifecycleReadController],
  providers: [
    { provide: AccountLifecycleReadService, useValue: reads },
    { provide: TraderAuthService, useValue: trader },
    { provide: AdminAuthService, useValue: admin },
  ],
})
class TestModule {}
describe("lifecycle read HTTP boundaries (auth/read service doubles)", () => {
  let app: INestApplication;
  let origin: string;
  beforeAll(async () => {
    app = await NestFactory.create(TestModule, { logger: false });
    app.setGlobalPrefix("api/v1");
    app.useGlobalFilters(new ApiErrorFilter());
    await app.listen(0, "127.0.0.1");
    origin = await app.getUrl();
  });
  afterAll(async () => {
    await app?.close();
  });
  beforeEach(() => {
    vi.resetAllMocks();
    trader.authenticate.mockResolvedValue({ surface: "TRADER", subjectId: owner, role: "TRADER" });
    admin.authenticate.mockResolvedValue({ surface: "ADMIN", subjectId: owner, role: "ADMIN" });
    admin.authorize.mockResolvedValue(undefined);
    reads.readOwned.mockResolvedValue({ model: "LEGACY", lifecycle: null });
    reads.readAdmin.mockResolvedValue({ model: "LEGACY", lifecycle: null });
    reads.readOwnedMany.mockResolvedValue({ asOf: "2026-11-05T12:00:00Z", accounts: [] });
  });
  const get = (path: string, cookie?: string) =>
    fetch(`${origin}/api/v1/${path}`, { headers: cookie ? { cookie } : {} });
  it("requires Trader credentials before a lookup", async () => {
    expect((await get("trading/accounts/PV-ONE/lifecycle", "pf_admin_access=admin")).status).toBe(
      401,
    );
    expect(reads.readOwned).not.toHaveBeenCalled();
  });
  it("accepts existing public IDs and returns non-cacheable owner reads", async () => {
    const response = await get("trading/accounts/PV-ONE/lifecycle", "pf_trader_access=trader");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(reads.readOwned).toHaveBeenCalledWith(owner, "PV-ONE");
  });
  it("validates and batches repeated IDs without changing credential surface", async () => {
    expect(
      (
        await get(
          "trading/account-lifecycles?accountId=PV-ONE&accountId=PV-TWO",
          "pf_trader_access=trader",
        )
      ).status,
    ).toBe(200);
    expect(reads.readOwnedMany).toHaveBeenCalledWith(owner, ["PV-ONE", "PV-TWO"]);
    expect(
      (
        await get(
          "trading/account-lifecycles?accountId=PV-ONE&accountId=PV-ONE",
          "pf_trader_access=trader",
        )
      ).status,
    ).toBe(400);
    expect(
      (await get("trading/accounts/not_valid/lifecycle", "pf_trader_access=trader")).status,
    ).toBe(400);
  });
  it("rejects a principal from the wrong Trader surface", async () => {
    trader.authenticate.mockResolvedValue({
      surface: "SUPPORT",
      subjectId: owner,
      role: "SUPPORT_AGENT",
    });
    expect((await get("trading/accounts/PV-ONE/lifecycle", "pf_trader_access=trader")).status).toBe(
      401,
    );
    expect(reads.readOwned).not.toHaveBeenCalled();
  });
  it("requires Admin read permission and never accepts a Trader cookie", async () => {
    expect(
      (await get(`admin/accounts/${account}/lifecycle`, "pf_trader_access=trader")).status,
    ).toBe(401);
    admin.authorize.mockRejectedValueOnce(
      Object.assign(new Error("ADMIN_PERMISSION_DENIED"), { code: "ADMIN_PERMISSION_DENIED" }),
    );
    expect((await get(`admin/accounts/${account}/lifecycle`, "pf_admin_access=admin")).status).toBe(
      403,
    );
    expect(reads.readAdmin).not.toHaveBeenCalled();
    expect((await get(`admin/accounts/${account}/lifecycle`, "pf_admin_access=admin")).status).toBe(
      200,
    );
    expect(admin.authorize).toHaveBeenCalledWith(
      expect.objectContaining({ surface: "ADMIN" }),
      "ACCOUNT_OPERATIONS_READ",
    );
    expect(reads.readAdmin).toHaveBeenCalledWith(account);
  });
  it("contains no mutation route or caller-supplied valuation", async () => {
    const response = await fetch(`${origin}/api/v1/trading/accounts/PV-ONE/lifecycle`, {
      method: "POST",
      headers: { cookie: "pf_trader_access=trader", "content-type": "application/json" },
      body: JSON.stringify({ equity: "999999" }),
    });
    expect(response.status).toBe(404);
    expect(reads.readOwned).not.toHaveBeenCalled();
  });
});
