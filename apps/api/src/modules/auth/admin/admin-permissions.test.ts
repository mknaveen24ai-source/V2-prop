import { describe, expect, it, vi } from "vitest";
import type { SessionPrincipal } from "../../../platform/security/auth-surface.js";
import { ADMIN_REAUTH_SCOPES, adminReauthSchema } from "./admin-auth.schemas.js";
import {
  ADMIN_PERMISSIONS,
  authorizeAdminPermission,
  isAdminPermission,
} from "./admin-permissions.js";

const admin: SessionPrincipal = Object.freeze({
  subjectId: "10000000-0000-4000-8000-000000000001",
  sessionId: "10000000-0000-4000-8000-000000000002",
  surface: "ADMIN",
  role: "ADMIN",
  tokenVersion: 1n,
});

function service(rowCount: number) {
  const query = vi.fn().mockResolvedValue({ rowCount, rows: rowCount ? [{}] : [] });
  return { database: { query }, query };
}

describe("Admin scoped permissions", () => {
  it("publishes a unique closed catalog for every operational Admin module", () => {
    expect(new Set(ADMIN_PERMISSIONS).size).toBe(ADMIN_PERMISSIONS.length);
    expect(ADMIN_PERMISSIONS).toEqual(
      expect.arrayContaining([
        "ACCOUNT_OPERATIONS_READ",
        "ACCOUNT_OPERATIONS_MANAGE",
        "ANALYTICS_READ",
        "KYC_READ",
        "KYC_REVIEW",
        "PAYMENTS_READ",
        "PAYMENTS_REVIEW",
        "PRODUCTS_READ",
        "PRODUCTS_MANAGE",
        "INVENTORY_READ",
        "INVENTORY_MANAGE",
        "BUNDLES_READ",
        "FUNDED_READ",
        "FUNDED_MANAGE",
        "PAYOUTS_READ",
        "PAYOUTS_MANAGE",
        "COMPETITIONS_READ",
        "COMPETITIONS_MANAGE",
        "SYSTEM_HEALTH_READ",
      ]),
    );
    expect(ADMIN_PERMISSIONS.every(isAdminPermission)).toBe(true);
    expect(isAdminPermission("ARBITRARY_ADMIN_POWER")).toBe(false);
  });

  it("rejects an authenticated Admin without Trader 360 permission", async () => {
    const test = service(0);
    await expect(
      authorizeAdminPermission(test.database, admin, "TRADER_360_READ"),
    ).rejects.toMatchObject({
      code: "ADMIN_PERMISSION_DENIED",
    });
  });

  it("rejects a cross-surface principal before querying Admin permissions", async () => {
    const test = service(1);
    await expect(
      authorizeAdminPermission(
        test.database,
        { ...admin, surface: "SUPPORT", role: "SUPPORT_AGENT" },
        "TRADER_360_READ",
      ),
    ).rejects.toMatchObject({ code: "AUTH_SURFACE_DENIED" });
    expect(test.query).not.toHaveBeenCalled();
  });

  it("allows a scoped Admin and lets SUPER_ADMIN bypass the permission row", async () => {
    const test = service(1);
    await expect(
      authorizeAdminPermission(test.database, admin, "TRADER_360_READ"),
    ).resolves.toBeUndefined();
    await expect(
      authorizeAdminPermission(test.database, { ...admin, role: "SUPER_ADMIN" }, "TRADER_360_READ"),
    ).resolves.toBeUndefined();
    expect(test.query).toHaveBeenCalledOnce();
  });

  it("adds exactly the Phase 5 affiliate and receipt-release names, with no new role", () => {
    expect(ADMIN_PERMISSIONS).toEqual(
      expect.arrayContaining([
        "AFFILIATES_READ",
        "AFFILIATE_COMMISSION_MANAGE",
        "AFFILIATE_DISCOUNT_MANAGE",
        "AFFILIATE_WITHDRAWALS_PROCESS",
        "PAYOUTS_PROCEED",
      ]),
    );
    expect(new Set(ADMIN_REAUTH_SCOPES).size).toBe(ADMIN_REAUTH_SCOPES.length);
    expect(ADMIN_REAUTH_SCOPES).toEqual(
      expect.arrayContaining([
        "AFFILIATE_COMMISSION_CHANGE",
        "AFFILIATE_DISCOUNT_CHANGE",
        "AFFILIATE_CATEGORY_POLICY_ACTIVATE",
        "AFFILIATE_WITHDRAWAL_DECISION",
        "BILLING_RECEIPT_RELEASE",
        "PAYOUT_PROCEED",
      ]),
    );
    expect(ADMIN_PERMISSIONS.filter((name) => /^ADMIN_(SUPER|FINANCE)/.test(name))).toEqual([]);
  });

  it("adds exactly the three Phase 8 guarded-adapter reauth scopes and no permission", () => {
    expect(ADMIN_REAUTH_SCOPES).toEqual(
      expect.arrayContaining([
        "RISK_BOUNDARY_DAY_RELEASE",
        "EVALUATION_RECONCILIATION_RESOLVE",
        "SUBSCRIPTION_PRICE_PUBLISH",
      ]),
    );
    expect(ADMIN_REAUTH_SCOPES.slice(-3)).toEqual([
      "RISK_BOUNDARY_DAY_RELEASE",
      "EVALUATION_RECONCILIATION_RESOLVE",
      "SUBSCRIPTION_PRICE_PUBLISH",
    ]);
    expect(
      adminReauthSchema.safeParse({
        password: "x",
        totpCode: "123456",
        scope: "SUBSCRIPTION_PRICE_PUBLISH",
      }).success,
    ).toBe(true);
  });

  it("denies a Phase 5 permission to an Admin without the row and allows the scoped Admin", async () => {
    const denied = service(0);
    await expect(
      authorizeAdminPermission(denied.database, admin, "AFFILIATE_WITHDRAWALS_PROCESS"),
    ).rejects.toMatchObject({ code: "ADMIN_PERMISSION_DENIED" });
    const allowed = service(1);
    await expect(
      authorizeAdminPermission(allowed.database, admin, "AFFILIATE_COMMISSION_MANAGE"),
    ).resolves.toBeUndefined();
    expect(allowed.query).toHaveBeenCalledWith(expect.stringContaining("admin_permissions"), [
      admin.subjectId,
      "AFFILIATE_COMMISSION_MANAGE",
    ]);
  });
});
