import type { AuditLogId } from "@propfirm/shared";

export interface AuditLogEntity {
  readonly id: AuditLogId;
  readonly actorType: "USER" | "STAFF" | "SYSTEM";
  readonly actorId: string;
  readonly action: string;
  readonly resource: string;
  readonly resourceId?: string | null;
  readonly details?: string | null; // JSON string payload
  readonly ipAddress: string;
  readonly createdAt: Date;
}
