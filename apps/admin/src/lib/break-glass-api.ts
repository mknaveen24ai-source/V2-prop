import { adminClient, AdminApiError } from "./api-client";

const API = "/api/v1/admin/break-glass";

export interface BreakGlassStatus {
  status: "INACTIVE" | "ACTIVE" | "EXPIRED" | "REVOKED";
  breakGlassId?: string;
  activatedBy?: string;
  reason?: string;
  activatedAt?: string;
  expiresAt?: string;
  revokedAt?: string | null;
}

function parse(value: unknown): BreakGlassStatus {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new AdminApiError(200, "INVALID_RESPONSE", "Invalid break-glass response");
  const row = value as Record<string, unknown>;
  if (!["INACTIVE", "ACTIVE", "EXPIRED", "REVOKED"].includes(String(row["status"])))
    throw new AdminApiError(200, "INVALID_RESPONSE", "Invalid break-glass status");
  return row as unknown as BreakGlassStatus;
}

export async function breakGlassStatus(signal?: AbortSignal): Promise<BreakGlassStatus> {
  return parse(await adminClient.request(API, { authenticated: true, signal }));
}

export async function activateBreakGlass(reason: string, proof: string) {
  return parse(
    await adminClient.request(`${API}/activate`, {
      method: "POST",
      authenticated: true,
      headers: { "x-admin-reauth-proof": proof },
      json: { reason, confirmation: "ACTIVATE BREAK GLASS" },
    }),
  );
}

export async function revokeBreakGlass(reason: string, proof: string) {
  return parse(
    await adminClient.request(`${API}/revoke`, {
      method: "POST",
      authenticated: true,
      headers: { "x-admin-reauth-proof": proof },
      json: { reason },
    }),
  );
}

export interface OrderHaltStatus {
  halted: boolean;
  changedAt: string;
  reason: string | null;
}

function parseOrderHalt(value: unknown): OrderHaltStatus {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new AdminApiError(200, "INVALID_RESPONSE", "Invalid order halt response");
  const row = value as Record<string, unknown>;
  if (typeof row["halted"] !== "boolean" || typeof row["changedAt"] !== "string")
    throw new AdminApiError(200, "INVALID_RESPONSE", "Invalid order halt state");
  return row as unknown as OrderHaltStatus;
}

export async function orderHaltStatus(signal?: AbortSignal): Promise<OrderHaltStatus> {
  return parseOrderHalt(
    await adminClient.request(`${API}/order-halt`, { authenticated: true, signal }),
  );
}

export async function changeOrderHalt(input: {
  reason: string;
  confirmation: "HALT NEW ORDERS" | "RESUME NEW ORDERS";
  idempotencyKey: string;
  proof: string;
}): Promise<OrderHaltStatus> {
  return parseOrderHalt(
    await adminClient.request(`${API}/order-halt`, {
      method: "POST",
      authenticated: true,
      headers: { "x-admin-reauth-proof": input.proof },
      json: {
        reason: input.reason,
        confirmation: input.confirmation,
        idempotencyKey: input.idempotencyKey,
      },
    }),
  );
}

export interface BalancePreview {
  accountId: string;
  publicAccountId: string;
  currentBalance: string;
  targetBalance: string;
  delta: string;
  currentEquity: string;
  floatingPnl: string;
  estimatedEquityAfter: string;
  openPositions: number;
  dailyFloor: string | null;
  drawdownFloor: string | null;
  warning: string | null;
  generatedAt: string;
}

function parseBalancePreview(value: unknown): BalancePreview {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new AdminApiError(200, "INVALID_RESPONSE", "Invalid balance preview");
  const row = value as Record<string, unknown>;
  for (const field of [
    "accountId",
    "currentBalance",
    "targetBalance",
    "delta",
    "currentEquity",
    "floatingPnl",
    "estimatedEquityAfter",
  ])
    if (typeof row[field] !== "string")
      throw new AdminApiError(200, "INVALID_RESPONSE", "Invalid balance preview");
  return row as unknown as BalancePreview;
}

export async function balancePreview(
  accountId: string,
  targetBalance: string,
): Promise<BalancePreview> {
  return parseBalancePreview(
    await adminClient.request(`${API}/accounts/${encodeURIComponent(accountId)}/balance-preview`, {
      method: "POST",
      authenticated: true,
      json: { targetBalance },
    }),
  );
}

export async function forceSetBalance(input: {
  accountId: string;
  targetBalance: string;
  expectedBalance: string;
  governanceRequestId: string;
  reason: string;
  reference?: string;
  idempotencyKey: string;
  proof: string;
}) {
  return adminClient.request(
    `${API}/accounts/${encodeURIComponent(input.accountId)}/force-balance`,
    {
      method: "POST",
      authenticated: true,
      headers: { "x-admin-reauth-proof": input.proof },
      json: {
        targetBalance: input.targetBalance,
        expectedBalance: input.expectedBalance,
        governanceRequestId: input.governanceRequestId,
        reason: input.reason,
        ...(input.reference === undefined ? {} : { reference: input.reference }),
        idempotencyKey: input.idempotencyKey,
        confirmation: "SET BALANCE",
        openPositionsAcknowledged: true,
      },
    },
  );
}
