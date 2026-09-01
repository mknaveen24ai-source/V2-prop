export type AuthSurface = "TRADER" | "ADMIN" | "SUPPORT";
export type AuthRole = "TRADER" | "SUPER_ADMIN" | "SUPPORT_AGENT";

export interface SessionPrincipal {
  readonly subjectId: string;
  readonly sessionId: string;
  readonly surface: AuthSurface;
  readonly role: AuthRole;
  readonly tokenVersion: bigint;
}

export class SurfaceAuthorizationError extends Error {
  override readonly name = "SurfaceAuthorizationError";
  readonly code = "AUTH_SURFACE_DENIED";
}

export function assertSurface(
  principal: SessionPrincipal,
  requiredSurface: AuthSurface,
  requiredRole: AuthRole,
): void {
  if (principal.surface !== requiredSurface || principal.role !== requiredRole) {
    throw new SurfaceAuthorizationError("Credential cannot authorize this security surface");
  }
}

export const AUTH_COOKIES = Object.freeze({
  TRADER: Object.freeze({ access: "pf_trader_access", refresh: "pf_trader_refresh" }),
  ADMIN: Object.freeze({
    access: "pf_admin_access",
    refresh: "pf_admin_refresh",
    preauth: "pf_admin_preauth",
  }),
  SUPPORT: Object.freeze({
    access: "pf_support_access",
    refresh: "pf_support_refresh",
    csrf: "pf_support_csrf",
  }),
});
