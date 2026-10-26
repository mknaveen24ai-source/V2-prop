import { adminClient, AdminApiError } from "./api-client";

type Data = Record<string, unknown>;
const API = "/api/v1/admin";

export type ErasureStatus = "REQUESTED" | "APPROVED" | "REJECTED" | "COMPLETED";
export const ERASURE_STATUSES: readonly ErasureStatus[] = [
  "REQUESTED",
  "APPROVED",
  "REJECTED",
  "COMPLETED",
];

function invalid(): AdminApiError {
  return new AdminApiError(200, "INVALID_RESPONSE", "The service returned invalid privacy data.");
}
function object(value: unknown): Data {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw invalid();
  return value as Data;
}
function text(value: unknown): string {
  if (typeof value !== "string") throw invalid();
  return value;
}
function nullableText(value: unknown): string | null {
  return value === null ? null : text(value);
}
function count(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) throw invalid();
  return value;
}
function erasureStatus(value: unknown): ErasureStatus {
  const parsed = text(value);
  if (!(ERASURE_STATUSES as readonly string[]).includes(parsed)) throw invalid();
  return parsed as ErasureStatus;
}

export interface ErasureRequest {
  id: string;
  userId: string;
  displayNumber: string;
  userStatus: string;
  requestedBy: "TRADER" | "ADMIN";
  requestNote: string | null;
  status: ErasureStatus;
  requestedAt: string;
  reviewedByAdminId: string | null;
  reviewReason: string | null;
  reviewedAt: string | null;
  executedByAdminId: string | null;
  completedAt: string | null;
  /** Records anonymised per table: counts only. */
  recordsAnonymised: Record<string, number>;
  financialRetentionUntil: string | null;
  kycRetentionUntil: string | null;
  kycFilesDeletedAt: string | null;
  /** Approval and execution are refused while any of these is non-zero. */
  blockers: {
    openPayouts: number;
    openPositions: number;
    workingOrders: number;
    /** D-54: OPEN risk flags naming the trader. */
    openRiskFlags: number;
    /** D-55: ACTIVE funded accounts with unpaid profit. */
    unpaidProfitAccounts: number;
    /** Funded accounts whose profit could not be evaluated (refused, not assumed fine). */
    unverifiedAccounts: number;
  };
  /** Erasing closes the account for good, whatever is still on it. */
  warnings: { activeFundedAccounts: number; activeTradingAccounts: number };
}

function parseErasure(item: unknown): ErasureRequest {
  const row = object(item);
  const blockers = object(row["blockers"]);
  const warnings = object(row["warnings"]);
  const requestedBy = text(row["requestedBy"]);
  if (requestedBy !== "TRADER" && requestedBy !== "ADMIN") throw invalid();
  const anonymised = object(row["recordsAnonymised"]);
  return {
    id: text(row["id"]),
    userId: text(row["userId"]),
    displayNumber: text(row["displayNumber"]),
    userStatus: text(row["userStatus"]),
    requestedBy,
    requestNote: nullableText(row["requestNote"]),
    status: erasureStatus(row["status"]),
    requestedAt: text(row["requestedAt"]),
    reviewedByAdminId: nullableText(row["reviewedByAdminId"]),
    reviewReason: nullableText(row["reviewReason"]),
    reviewedAt: nullableText(row["reviewedAt"]),
    executedByAdminId: nullableText(row["executedByAdminId"]),
    completedAt: nullableText(row["completedAt"]),
    recordsAnonymised: Object.fromEntries(
      Object.entries(anonymised).map(([table, value]) => [table, count(value)]),
    ),
    financialRetentionUntil: nullableText(row["financialRetentionUntil"]),
    kycRetentionUntil: nullableText(row["kycRetentionUntil"]),
    kycFilesDeletedAt: nullableText(row["kycFilesDeletedAt"]),
    blockers: {
      openPayouts: count(blockers["openPayouts"]),
      openPositions: count(blockers["openPositions"]),
      workingOrders: count(blockers["workingOrders"]),
      openRiskFlags: count(blockers["openRiskFlags"]),
      unpaidProfitAccounts: count(blockers["unpaidProfitAccounts"]),
      unverifiedAccounts: count(blockers["unverifiedAccounts"]),
    },
    warnings: {
      activeFundedAccounts: count(warnings["activeFundedAccounts"]),
      activeTradingAccounts: count(warnings["activeTradingAccounts"]),
    },
  };
}

export async function erasureList(
  status: ErasureStatus | undefined,
  signal?: AbortSignal,
): Promise<ErasureRequest[]> {
  const query = status === undefined ? "" : `?status=${status}`;
  const data = await adminClient.request(`${API}/privacy/erasures${query}`, {
    authenticated: true,
    signal,
  });
  if (!Array.isArray(data)) throw invalid();
  return data.map(parseErasure);
}

/** On a trader's behalf (for example a request received by e-mail); another admin approves it. */
export async function fileErasure(input: {
  userId: string;
  note?: string;
}): Promise<ErasureRequest> {
  return parseErasure(
    await adminClient.request(`${API}/privacy/erasures`, {
      authenticated: true,
      method: "POST",
      json: input,
    }),
  );
}

export async function reviewErasure(
  id: string,
  input: { decision: "APPROVE" | "REJECT"; reason: string },
): Promise<ErasureRequest> {
  return parseErasure(
    await adminClient.request(`${API}/privacy/erasures/${encodeURIComponent(id)}/review`, {
      authenticated: true,
      method: "POST",
      json: input,
    }),
  );
}

export async function reauthenticatePrivacy(password: string, totpCode: string): Promise<string> {
  const row = object(
    await adminClient.request(`${API}/auth/reauth`, {
      method: "POST",
      authenticated: true,
      json: { scope: "PRIVACY_ERASURE", password, totpCode },
    }),
  );
  if (row["reauthenticated"] !== true || row["scope"] !== "PRIVACY_ERASURE") throw invalid();
  return text(row["proof"]);
}

/** Irreversible: anonymises the person, keeps financial records. */
export async function executeErasure(id: string, proof: string): Promise<ErasureRequest> {
  return parseErasure(
    await adminClient.request(`${API}/privacy/erasures/${encodeURIComponent(id)}/execute`, {
      authenticated: true,
      method: "POST",
      headers: { "x-admin-reauth-proof": proof },
    }),
  );
}

export interface ExportRequestSummary {
  id: string;
  userId: string;
  displayNumber: string;
  status: string;
  requestedAt: string;
  readyAt: string | null;
  expiresAt: string | null;
  downloadCount: number;
  failureCode: string | null;
}

/** Status and counters only: admins never download a trader's export. */
export async function exportList(signal?: AbortSignal): Promise<ExportRequestSummary[]> {
  const data = await adminClient.request(`${API}/privacy/exports`, { authenticated: true, signal });
  if (!Array.isArray(data)) throw invalid();
  return data.map((item) => {
    const row = object(item);
    return {
      id: text(row["id"]),
      userId: text(row["userId"]),
      displayNumber: text(row["displayNumber"]),
      status: text(row["status"]),
      requestedAt: text(row["requestedAt"]),
      readyAt: nullableText(row["readyAt"]),
      expiresAt: nullableText(row["expiresAt"]),
      downloadCount: count(row["downloadCount"]),
      failureCode: nullableText(row["failureCode"]),
    };
  });
}
