import { describe, expect, it, vi } from "vitest";
import type { SessionPrincipal } from "../../../platform/security/auth-surface.js";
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
});
