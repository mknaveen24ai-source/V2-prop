import { adminClient, AdminApiError } from "./api-client";

type Data = Record<string, unknown>;
const API = "/api/v1/admin";

/** Mirrors `POLICY_DOCUMENT_TYPES` in `@propfirm/database`; the service owns the list. */
export const POLICY_DOCUMENT_TYPES = [
  "TERMS",
  "PRIVACY",
  "RISK_DISCLOSURE",
  "REFUND",
  "PAYOUT",
] as const;
export type PolicyDocumentType = (typeof POLICY_DOCUMENT_TYPES)[number];
export type PolicyStatus = "DRAFT" | "SCHEDULED" | "PUBLISHED";

export const POLICY_TYPE_LABELS: Readonly<Record<PolicyDocumentType, string>> = Object.freeze({
  TERMS: "Terms of Service",
  PRIVACY: "Privacy Notice",
  RISK_DISCLOSURE: "Risk Disclosure",
  REFUND: "Refund Policy",
  PAYOUT: "Payout Terms",
});

/** D-09: publishing one of these makes every trader accept it before they can continue. */
export const REACCEPTANCE_TYPES: readonly PolicyDocumentType[] = [
  "TERMS",
  "PRIVACY",
  "RISK_DISCLOSURE",
];

/** Version label rule shared with the API (`policyVersionParamSchema`). */
export const POLICY_VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function invalid(): AdminApiError {
  return new AdminApiError(200, "INVALID_RESPONSE", "The service returned invalid policy data.");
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
function documentType(value: unknown): PolicyDocumentType {
  const parsed = text(value);
  if (!(POLICY_DOCUMENT_TYPES as readonly string[]).includes(parsed)) throw invalid();
  return parsed as PolicyDocumentType;
}
function status(value: unknown): PolicyStatus {
  const parsed = text(value);
  if (parsed !== "DRAFT" && parsed !== "SCHEDULED" && parsed !== "PUBLISHED") throw invalid();
  return parsed;
}

export interface PolicyVersion {
  id: string;
  documentType: PolicyDocumentType;
  version: string;
  title: string;
  contentSha256: string;
  publishedAt: string | null;
  effectiveAt: string | null;
  createdAt: string;
  /** The placeholder that marks acceptances recorded before versioning; it holds no wording. */
  legacy: boolean;
}
export interface AdminPolicyVersion extends PolicyVersion {
  status: PolicyStatus;
  createdByAdminId: string | null;
  /** A count as a decimal string. */
  acceptanceCount: string;
}
export interface PolicyContent extends PolicyVersion {
  content: string;
}

function version(row: Data): PolicyVersion {
  return {
    id: text(row["id"]),
    documentType: documentType(row["documentType"]),
    version: text(row["version"]),
    title: text(row["title"]),
    contentSha256: text(row["contentSha256"]),
    publishedAt: nullableText(row["publishedAt"]),
    effectiveAt: nullableText(row["effectiveAt"]),
    createdAt: text(row["createdAt"]),
    legacy: row["legacy"] === true,
  };
}

export async function policyList(
  type: PolicyDocumentType | undefined,
  signal?: AbortSignal,
): Promise<AdminPolicyVersion[]> {
  const query = type === undefined ? "" : `?type=${encodeURIComponent(type)}`;
  const rows: unknown = await adminClient.request(`${API}/policies${query}`, {
    authenticated: true,
    signal,
  });
  if (!Array.isArray(rows)) throw invalid();
  return rows.map((item) => {
    const row = object(item);
    return {
      ...version(row),
      status: status(row["status"]),
      createdByAdminId: nullableText(row["createdByAdminId"]),
      acceptanceCount: text(row["acceptanceCount"]),
    };
  });
}

export async function policyDetail(id: string, signal?: AbortSignal): Promise<PolicyContent> {
  const row = object(
    await adminClient.request(`${API}/policies/${encodeURIComponent(id)}`, {
      authenticated: true,
      signal,
    }),
  );
  return { ...version(row), content: text(row["content"]) };
}

export async function createPolicyDraft(input: {
  documentType: PolicyDocumentType;
  version: string;
  title: string;
  content: string;
}): Promise<PolicyVersion> {
  return version(
    object(
      await adminClient.request(`${API}/policies`, {
        authenticated: true,
        method: "POST",
        json: input,
      }),
    ),
  );
}

export async function discardPolicyDraft(id: string): Promise<void> {
  await adminClient.request(`${API}/policies/${encodeURIComponent(id)}`, {
    authenticated: true,
    method: "DELETE",
  });
}

/** Publishes a draft exactly once. `effectiveAt` (ISO) may be later than now for a notice period. */
export async function publishPolicy(id: string, effectiveAt?: string): Promise<void> {
  await adminClient.request(`${API}/policies/${encodeURIComponent(id)}/publish`, {
    authenticated: true,
    method: "POST",
    json: effectiveAt === undefined ? {} : { effectiveAt },
  });
}
