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
function boolean(value: unknown, name: string): boolean {
  if (typeof value !== "boolean") throw invalid(name);
  return value;
}
function integer(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw invalid(name);
  return value;
}
function list<T>(value: unknown, name: string, parser: (item: unknown) => T): T[] {
  if (!Array.isArray(value)) throw invalid(name);
  return value.map(parser);
}
function pagination(value: unknown) {
  const row = object(value, "pagination");
  return {
    limit: integer(row["limit"], "page limit"),
    offset: integer(row["offset"], "page offset"),
    hasMore: boolean(row["hasMore"], "more pages"),
  };
}

export type AdminPermission =
  | "NEWS_CALENDAR_READ"
  | "NEWS_CALENDAR_MANAGE"
  | "TRADER_360_READ"
  | "ACCOUNT_OPERATIONS_READ"
  | "ACCOUNT_OPERATIONS_MANAGE"
  | "ANALYTICS_READ"
  | "KYC_READ"
  | "KYC_REVIEW"
  | "CHALLENGE_REVIEW_READ"
  | "CHALLENGE_REVIEW_DECIDE"
  | "PAYMENTS_READ"
  | "PAYMENTS_REVIEW"
  | "PRODUCTS_READ"
  | "PRODUCTS_MANAGE"
  | "INVENTORY_READ"
  | "INVENTORY_MANAGE"
  | "BUNDLES_READ"
  | "FUNDED_READ"
  | "FUNDED_MANAGE"
  | "PAYOUTS_READ"
  | "PAYOUTS_MANAGE"
  | "PAYOUTS_PROCEED"
  | "COMPETITIONS_READ"
  | "COMPETITIONS_MANAGE"
  | "SYSTEM_HEALTH_READ"
  | "AUDIT_READ"
  | "GOVERNANCE_READ"
  | "RISK_HOLDS_READ"
  | "RISK_HOLDS_RESOLVE"
  | "RISK_FLAGS_READ"
  | "RISK_FLAGS_REVIEW"
  | "POLICIES_MANAGE"
  | "PRIVACY_READ"
  | "PRIVACY_MANAGE"
  | "AFFILIATES_READ"
  | "AFFILIATE_COMMISSION_MANAGE"
  | "AFFILIATE_DISCOUNT_MANAGE"
  | "AFFILIATE_WITHDRAWALS_PROCESS";
export const adminPermissions: readonly AdminPermission[] = [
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
  "RISK_FLAGS_READ",
  "RISK_FLAGS_REVIEW",
  "POLICIES_MANAGE",
  "PRIVACY_READ",
  "PRIVACY_MANAGE",
  "AFFILIATES_READ",
  "AFFILIATE_COMMISSION_MANAGE",
  "AFFILIATE_DISCOUNT_MANAGE",
  "AFFILIATE_WITHDRAWALS_PROCESS",
];

export async function reauthenticateAdmin(
  scope:
    | "ADMIN_IDENTITY_MANAGEMENT"
    | "ADMIN_GOVERNANCE_DECISION"
    | "BREAK_GLASS_ACTIVATION"
    | "BREAK_GLASS_ACTION"
    | "BALANCE_ADJUSTMENT"
    | "NEWS_CALENDAR_PUBLISH"
    | "COUPON_FREE_GRANT"
    | "COUPON_FUNDED_UNLOCK"
    | "PAYOUT_PROCEED"
    | "RISK_BOUNDARY_DAY_RELEASE"
    | "EVALUATION_RECONCILIATION_RESOLVE",
  password: string,
  totpCode: string,
): Promise<string> {
  const row = object(
    await adminClient.request(`${API}/auth/reauth`, {
      method: "POST",
      authenticated: true,
      json: { scope, password, totpCode },
    }),
    "reauthentication",
  );
  if (row["reauthenticated"] !== true || row["scope"] !== scope) throw invalid("reauthentication");
  return text(row["proof"], "reauthentication proof");
}

export interface AuditItem {
  id: string;
  actor: {
    id: string | null;
    email: string | null;
    displayName: string | null;
    role: string | null;
  };
  action: string;
  target: { type: string | null; id: string | null };
  reason: string | null;
  before: unknown;
  after: unknown;
  requestId: string | null;
  correlationId: string | null;
  success: boolean | null;
  timestamp: string;
}

function auditItem(value: unknown): AuditItem {
  const row = object(value, "audit event");
  const actor = object(row["actor"], "audit actor");
  const target = object(row["target"], "audit target");
  return {
    id: text(row["id"], "audit ID"),
    actor: {
      id: nullableText(actor["id"], "actor ID"),
      email: nullableText(actor["email"], "actor email"),
      displayName: nullableText(actor["displayName"], "actor name"),
      role: nullableText(actor["role"], "actor role"),
    },
    action: text(row["action"], "audit action"),
    target: {
      type: nullableText(target["type"], "target type"),
      id: nullableText(target["id"], "target ID"),
    },
    reason: nullableText(row["reason"], "audit reason"),
    before: row["before"],
    after: row["after"],
    requestId: nullableText(row["requestId"], "request ID"),
    correlationId: nullableText(row["correlationId"], "correlation ID"),
    success: row["success"] === null ? null : boolean(row["success"], "audit outcome"),
    timestamp: text(row["timestamp"], "audit timestamp"),
  };
}

export interface AuditFilters {
  actor?: string;
  action?: string;
  entityType?: string;
  entityId?: string;
  from?: string;
  to?: string;
  requestId?: string;
  limit?: number;
  offset?: number;
}

export async function auditEvents(filters: AuditFilters, signal?: AbortSignal) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== "") query.set(key, String(value));
  }
  const row = object(
    await adminClient.request(`${API}/audit?${query.toString()}`, { authenticated: true, signal }),
    "audit page",
  );
  return {
    items: list(row["items"], "audit events", auditItem),
    pagination: pagination(row["pagination"]),
  };
}

export interface ManagedAdmin {
  id: string;
  email: string;
  displayName: string;
  role: "ADMIN" | "SUPER_ADMIN";
  status: string;
  permissions: AdminPermission[];
  twoFactorEnabled: boolean;
  tokenVersion: string;
  createdAt: string;
  updatedAt: string;
}

function managedAdmin(value: unknown): ManagedAdmin {
  const row = object(value, "Admin identity");
  const role = text(row["role"], "Admin role");
  if (role !== "ADMIN" && role !== "SUPER_ADMIN") throw invalid("Admin role");
  const permissions = list(row["permissions"], "Admin permissions", (item) =>
    text(item, "permission"),
  );
  if (permissions.some((item) => !adminPermissions.includes(item as AdminPermission))) {
    throw invalid("Admin permissions");
  }
  return {
    id: text(row["id"], "Admin ID"),
    email: text(row["email"], "Admin email"),
    displayName: text(row["displayName"], "Admin name"),
    role,
    status: text(row["status"], "Admin status"),
    permissions: permissions as AdminPermission[],
    twoFactorEnabled: boolean(row["twoFactorEnabled"], "two-factor state"),
    tokenVersion: text(row["tokenVersion"], "token version"),
    createdAt: text(row["createdAt"], "created date"),
    updatedAt: text(row["updatedAt"], "updated date"),
  };
}

export async function managedAdmins(query = "", signal?: AbortSignal) {
  const search = new URLSearchParams({ limit: "50", offset: "0" });
  if (query.trim()) search.set("query", query.trim());
  const row = object(
    await adminClient.request(`${API}/admin-users?${search.toString()}`, {
      authenticated: true,
      signal,
    }),
    "Admin users page",
  );
  return {
    items: list(row["items"], "Admin identities", managedAdmin),
    pagination: pagination(row["pagination"]),
  };
}

export async function createManagedAdmin(
  input: {
    email: string;
    displayName: string;
    role: "ADMIN" | "SUPER_ADMIN";
    permissions: AdminPermission[];
    reason: string;
  },
  proof: string,
) {
  return object(
    await adminClient.request(`${API}/admin-users`, {
      method: "POST",
      authenticated: true,
      headers: { "x-admin-reauth-proof": proof },
      json: input,
    }),
    "Admin creation",
  );
}

export async function changeManagedAdminAccess(
  id: string,
  input: { role: "ADMIN" | "SUPER_ADMIN"; permissions: AdminPermission[]; reason: string },
  proof: string,
) {
  return managedAdmin(
    await adminClient.request(`${API}/admin-users/${encodeURIComponent(id)}/access`, {
      method: "PATCH",
      authenticated: true,
      headers: { "x-admin-reauth-proof": proof },
      json: input,
    }),
  );
}

export async function adminLifecycleAction(
  id: string,
  action: "disable" | "enable" | "revoke-sessions",
  reason: string,
  proof: string,
) {
  return adminClient.request(`${API}/admin-users/${encodeURIComponent(id)}/${action}`, {
    method: "POST",
    authenticated: true,
    headers: { "x-admin-reauth-proof": proof },
    json: { reason },
  });
}

export interface GovernanceRequest {
  id: string;
  requester: { id: string; displayName: string };
  actionType: "ADMIN_ACCESS_REVIEW" | "FORCE_SET_BALANCE";
  target: { type: string; id: string };
  reason: string;
  payload: Json;
  status: "REQUESTED" | "APPROVED" | "REJECTED";
  executionStatus: string;
  createdAt: string;
  approver: { id: string; displayName: string | null } | null;
  decisionReason: string | null;
  decisionAt: string | null;
}

function governanceRequest(value: unknown): GovernanceRequest {
  const row = object(value, "governance request");
  const requester = object(row["requester"], "requester");
  const target = object(row["target"], "target");
  const approver = row["approver"] === null ? null : object(row["approver"], "approver");
  const actionType = text(row["actionType"], "action type");
  const status = text(row["status"], "governance status");
  if (actionType !== "ADMIN_ACCESS_REVIEW" && actionType !== "FORCE_SET_BALANCE")
    throw invalid("action type");
  if (status !== "REQUESTED" && status !== "APPROVED" && status !== "REJECTED") {
    throw invalid("governance status");
  }
  return {
    id: text(row["id"], "request ID"),
    requester: {
      id: text(requester["id"], "requester ID"),
      displayName: text(requester["displayName"], "requester name"),
    },
    actionType,
    target: { type: text(target["type"], "target type"), id: text(target["id"], "target ID") },
    reason: text(row["reason"], "reason"),
    payload: object(row["payload"], "governance payload"),
    status,
    executionStatus: text(row["executionStatus"], "execution status"),
    createdAt: text(row["createdAt"], "created date"),
    approver:
      approver === null
        ? null
        : {
            id: text(approver["id"], "approver ID"),
            displayName: nullableText(approver["displayName"], "approver name"),
          },
    decisionReason: nullableText(row["decisionReason"], "decision reason"),
    decisionAt: nullableText(row["decisionAt"], "decision date"),
  };
}

export async function governanceRequests(status = "", signal?: AbortSignal) {
  const query = new URLSearchParams({ limit: "50", offset: "0" });
  if (status) query.set("status", status);
  const row = object(
    await adminClient.request(`${API}/governance?${query.toString()}`, {
      authenticated: true,
      signal,
    }),
    "governance page",
  );
  return {
    items: list(row["items"], "governance requests", governanceRequest),
    pagination: pagination(row["pagination"]),
  };
}

export async function createGovernanceRequest(
  input: { targetId: string; reason: string; proposedRole?: "ADMIN" | "SUPER_ADMIN" },
  proof: string,
) {
  return adminClient.request(`${API}/governance`, {
    method: "POST",
    authenticated: true,
    headers: { "x-admin-reauth-proof": proof },
    json: {
      actionType: "ADMIN_ACCESS_REVIEW",
      targetType: "ADMIN_IDENTITY",
      targetId: input.targetId,
      reason: input.reason,
      payload: input.proposedRole === undefined ? {} : { proposedRole: input.proposedRole },
    },
  });
}

export async function createBalanceGovernanceRequest(
  accountId: string,
  targetBalance: string,
  reason: string,
  proof: string,
): Promise<string> {
  const row = object(
    await adminClient.request(`${API}/governance`, {
      method: "POST",
      authenticated: true,
      headers: { "x-admin-reauth-proof": proof },
      json: {
        actionType: "FORCE_SET_BALANCE",
        targetType: "TRADING_ACCOUNT",
        targetId: accountId,
        reason,
        payload: { targetBalance },
      },
    }),
    "balance governance request",
  );
  return text(row["id"], "governance request ID");
}

export async function decideGovernanceRequest(
  id: string,
  decision: "APPROVED" | "REJECTED",
  reason: string,
  proof: string,
) {
  return adminClient.request(`${API}/governance/${encodeURIComponent(id)}/decision`, {
    method: "POST",
    authenticated: true,
    headers: { "x-admin-reauth-proof": proof },
    json: { decision, reason },
  });
}
