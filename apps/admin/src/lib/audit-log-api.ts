import { adminClient, AdminApiError } from "./api-client";

const API = "/api/v1/admin";
type Json = Record<string, unknown>;

function invalid(name: string): AdminApiError {
  return new AdminApiError(200, "INVALID_RESPONSE", `The service returned invalid ${name} data.`);
}
function object(value: unknown, name: string): Json {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw invalid(name);
  return value as Json;
}
function text(value: unknown, name: string): string {
  if (typeof value !== "string") throw invalid(name);
  return value;
}
function nullableText(value: unknown, name: string): string | null {
  return value === null ? null : text(value, name);
}
function list<T>(value: unknown, name: string, parser: (item: unknown) => T): T[] {
  if (!Array.isArray(value)) throw invalid(name);
  return value.map(parser);
}

/** One row of the single append-only admin/support audit trail (read-only in this UI). */
export interface AuditLogItem {
  id: string;
  occurredAt: string;
  surface: "ADMIN" | "SUPPORT";
  actor: {
    id: string | null;
    role: string;
    email: string | null;
    displayName: string | null;
  };
  action: string;
  target: { type: string; id: string | null };
  before: unknown;
  after: unknown;
  ip: string | null;
  userAgent: string | null;
  requestId: string;
  recordedInTransaction: boolean;
}

function auditLogItem(value: unknown): AuditLogItem {
  const row = object(value, "audit log event");
  const actor = object(row["actor"], "audit log actor");
  const target = object(row["target"], "audit log target");
  const surface = text(row["surface"], "audit log surface");
  if (surface !== "ADMIN" && surface !== "SUPPORT") throw invalid("audit log surface");
  if (typeof row["recordedInTransaction"] !== "boolean") throw invalid("audit log record flag");
  return {
    id: text(row["id"], "audit log ID"),
    occurredAt: text(row["occurredAt"], "audit log time"),
    surface,
    actor: {
      id: nullableText(actor["id"], "audit log actor ID"),
      role: text(actor["role"], "audit log actor role"),
      email: nullableText(actor["email"], "audit log actor email"),
      displayName: nullableText(actor["displayName"], "audit log actor name"),
    },
    action: text(row["action"], "audit log action"),
    target: {
      type: text(target["type"], "audit log target type"),
      id: nullableText(target["id"], "audit log target ID"),
    },
    before: row["before"] ?? null,
    after: row["after"] ?? null,
    ip: nullableText(row["ip"], "audit log IP"),
    userAgent: nullableText(row["userAgent"], "audit log user agent"),
    requestId: text(row["requestId"], "audit log request ID"),
    recordedInTransaction: row["recordedInTransaction"],
  };
}

export interface AuditLogFilters {
  actorId?: string | undefined;
  action?: string | undefined;
  targetType?: string | undefined;
  targetId?: string | undefined;
  requestId?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  limit?: number | undefined;
  cursor?: string | undefined;
}

export interface AuditLogPage {
  items: AuditLogItem[];
  pagination: { limit: number; hasMore: boolean; nextCursor: string | null };
}

export async function auditLogEvents(
  filters: AuditLogFilters,
  signal?: AbortSignal,
): Promise<AuditLogPage> {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== "") query.set(key, String(value));
  }
  const row = object(
    await adminClient.request(`${API}/audit-events?${query.toString()}`, {
      authenticated: true,
      signal,
    }),
    "audit log page",
  );
  const pagination = object(row["pagination"], "audit log pagination");
  if (typeof pagination["limit"] !== "number" || typeof pagination["hasMore"] !== "boolean")
    throw invalid("audit log pagination");
  return {
    items: list(row["items"], "audit log events", auditLogItem),
    pagination: {
      limit: pagination["limit"],
      hasMore: pagination["hasMore"],
      nextCursor: nullableText(pagination["nextCursor"], "audit log cursor"),
    },
  };
}
