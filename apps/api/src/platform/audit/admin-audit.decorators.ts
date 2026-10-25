import { SetMetadata } from "@nestjs/common";

export const ADMIN_AUDIT_METADATA = "prop-venturas:admin-audit";
export const ADMIN_AUDIT_EXEMPT_METADATA = "prop-venturas:admin-audit-exempt";

export interface AdminAuditOptions {
  /** Stable machine name of the operation, e.g. `RISK_HOLD_RESOLVE`. */
  readonly action: string;
  /** What the operation acts on, e.g. `RISK_HOLD`. */
  readonly targetType: string;
  /** Route parameter that carries the default target id (the service may refine it). */
  readonly targetParam?: string;
}

/** Marks an admin/support mutation handler. The service path must call `recordAdminAuditEvent`
 * inside the transaction that performs the mutation; the interceptor enforces it. */
export const AdminAudit = (options: AdminAuditOptions): MethodDecorator =>
  SetMetadata(ADMIN_AUDIT_METADATA, Object.freeze({ ...options }));

/** Explicitly classifies an admin/support POST/PUT/PATCH/DELETE handler that is not an auditable
 * mutation (read-only POST) or whose evidence already lives in a durable, equivalent record. The
 * reason is mandatory and pinned by the discovery test. */
export const AdminAuditExempt = (reason: string): MethodDecorator => {
  if (reason.trim().length < 20) throw new Error("ADMIN_AUDIT_EXEMPT_REASON_REQUIRED");
  return SetMetadata(ADMIN_AUDIT_EXEMPT_METADATA, reason);
};
