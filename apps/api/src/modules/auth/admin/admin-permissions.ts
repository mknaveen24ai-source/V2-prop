import {
  SurfaceAuthorizationError,
  type SessionPrincipal,
} from "../../../platform/security/auth-surface.js";

export const ADMIN_PERMISSIONS = [
  "NEWS_CALENDAR_READ",
  "NEWS_CALENDAR_MANAGE",
  "TRADER_360_READ",
  "ACCOUNT_OPERATIONS_READ",
  "ACCOUNT_OPERATIONS_MANAGE",
  "ANALYTICS_READ",
  "KYC_READ",
  "KYC_REVIEW",
  "CHALLENGE_REVIEW_READ",
  "CHALLENGE_REVIEW_DECIDE",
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
  "PAYOUTS_PROCEED",
  "COMPETITIONS_READ",
  "COMPETITIONS_MANAGE",
  "SYSTEM_HEALTH_READ",
  "AUDIT_READ",
  "GOVERNANCE_READ",
  "RISK_HOLDS_READ",
  "RISK_HOLDS_RESOLVE",
  // Phase 06: fraud flags (F-01/F-02/P-02), policy documents (L-03), data-subject rights (L-02).
  "RISK_FLAGS_READ",
  "RISK_FLAGS_REVIEW",
  "POLICIES_MANAGE",
  "PRIVACY_READ",
  "PRIVACY_MANAGE",
  // PV-ROLLING-MODEL-002 Phase 5: affiliate configuration, discounts, category policy, withdrawals.
  "AFFILIATES_READ",
  "AFFILIATE_COMMISSION_MANAGE",
  "AFFILIATE_DISCOUNT_MANAGE",
  "AFFILIATE_WITHDRAWALS_PROCESS",
] as const;

export type AdminPermission = (typeof ADMIN_PERMISSIONS)[number];

export class AdminAuthorizationError extends Error {
  override readonly name = "AdminAuthorizationError";
  readonly code = "ADMIN_PERMISSION_DENIED";
}

export function assertAdminPrincipal(principal: SessionPrincipal): void {
  if (
    principal.surface !== "ADMIN" ||
    (principal.role !== "ADMIN" && principal.role !== "SUPER_ADMIN")
  ) {
    throw new SurfaceAuthorizationError("Credential cannot authorize this security surface");
  }
}

export function assertSuperAdmin(principal: SessionPrincipal): void {
  if (principal.surface !== "ADMIN" || principal.role !== "SUPER_ADMIN") {
    throw new AdminAuthorizationError("Super Admin permission is required");
  }
}

export function isAdminPermission(value: string): value is AdminPermission {
  return (ADMIN_PERMISSIONS as readonly string[]).includes(value);
}

interface PermissionQuery {
  query(
    text: string,
    parameters: readonly unknown[],
  ): Promise<{ readonly rowCount: number | null }>;
}

export async function authorizeAdminPermission(
  database: PermissionQuery,
  principal: SessionPrincipal,
  permission: AdminPermission,
): Promise<void> {
  assertAdminPrincipal(principal);
  if (principal.role === "SUPER_ADMIN") return;
  const result = await database.query(
    `SELECT 1 FROM admin_permissions WHERE admin_id=$1 AND permission_key=$2`,
    [principal.subjectId, permission],
  );
  if (result.rowCount !== 1) {
    throw new AdminAuthorizationError("Admin permission is denied");
  }
}
