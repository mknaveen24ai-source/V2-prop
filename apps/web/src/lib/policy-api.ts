import { createPublicApiClient } from "./api-client";

export const POLICY_DOCUMENT_TYPES = [
  "TERMS",
  "PRIVACY",
  "RISK_DISCLOSURE",
  "REFUND",
  "PAYOUT",
] as const;
export type PolicyDocumentType = (typeof POLICY_DOCUMENT_TYPES)[number];

export const POLICY_DRAFT_BANNER = "DRAFT — REQUIRES LEGAL REVIEW";

const POLICY_NAMES: Readonly<Record<PolicyDocumentType, string>> = {
  TERMS: "Terms",
  PRIVACY: "Privacy Notice",
  RISK_DISCLOSURE: "Risk Disclosure",
  REFUND: "Refund Policy",
  PAYOUT: "Payout Policy",
};

const POLICY_SLUGS: Readonly<Record<PolicyDocumentType, string>> = {
  TERMS: "terms",
  PRIVACY: "privacy",
  RISK_DISCLOSURE: "risk-disclosure",
  REFUND: "refund",
  PAYOUT: "payout",
};

export function policyName(type: PolicyDocumentType): string {
  return POLICY_NAMES[type];
}

/** Public, in-app page for one policy document (renders the current version, L-01). */
export function policyPath(type: PolicyDocumentType): string {
  return `/legal/${POLICY_SLUGS[type]}`;
}

export function policyTypeFromSlug(slug: string | undefined): PolicyDocumentType | null {
  return POLICY_DOCUMENT_TYPES.find((type) => POLICY_SLUGS[type] === slug) ?? null;
}

export interface PolicyVersionSummary {
  readonly id: string;
  readonly documentType: PolicyDocumentType;
  readonly version: string;
  readonly title: string;
  readonly contentSha256: string;
  readonly publishedAt: string | null;
  readonly effectiveAt: string | null;
  readonly createdAt: string;
  readonly legacy: boolean;
}

export interface PolicyVersionContent extends PolicyVersionSummary {
  readonly content: string;
}

export interface PolicyPageView {
  readonly documentType: PolicyDocumentType;
  readonly display: Readonly<{
    kind: "PUBLISHED" | "DRAFT" | "NONE";
    draftBanner: string | null;
    document: PolicyVersionContent | null;
  }>;
  readonly history: readonly PolicyVersionSummary[];
  readonly upcoming: PolicyVersionSummary | null;
}

export interface PolicyAcceptanceStatus {
  readonly id: string;
  readonly documentType: PolicyDocumentType;
  readonly version: string;
  readonly title: string;
  readonly contentSha256: string;
  readonly effectiveAt: string;
  readonly accepted: boolean;
}

export interface TraderPolicyStatus {
  readonly required: readonly PolicyAcceptanceStatus[];
  readonly outstanding: readonly PolicyAcceptanceStatus[];
  readonly blocked: boolean;
}

async function read<T>(path: string, signal?: AbortSignal): Promise<T> {
  return (
    await createPublicApiClient().request<{ data: T }>(`/api/v1/${path}`, {
      ...(signal ? { signal } : {}),
    })
  ).data;
}

export const getPolicyPage = (type: PolicyDocumentType, signal?: AbortSignal) =>
  read<PolicyPageView>(`policies/${type}`, signal);

export const getPolicyVersion = (type: PolicyDocumentType, version: string, signal?: AbortSignal) =>
  read<PolicyVersionContent>(`policies/${type}/versions/${encodeURIComponent(version)}`, signal);

export const getTraderPolicyStatus = (signal?: AbortSignal) =>
  read<TraderPolicyStatus>("me/policies", signal);

/** Accepts exactly the current versions the dialog showed; the server refuses stale ids. */
export async function acceptPolicies(documentIds: readonly string[]): Promise<TraderPolicyStatus> {
  return (
    await createPublicApiClient().request<{ data: TraderPolicyStatus }>(
      "/api/v1/me/policies/accept",
      { method: "POST", json: { documentIds } },
    )
  ).data;
}
