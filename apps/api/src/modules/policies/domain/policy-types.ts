import { LEGACY_POLICY_VERSION, POLICY_DOCUMENT_TYPES } from "@propfirm/database";
import type { PolicyDocumentType } from "@propfirm/database";

export { LEGACY_POLICY_VERSION, POLICY_DOCUMENT_TYPES };
export type { PolicyDocumentType };

/**
 * D-09 (re-acceptance blocks use) applies to the documents every trader agrees to at registration.
 * Refund and Payout terms are presented where they apply (checkout, payout), never as a login block.
 */
export const REQUIRED_ACCEPTANCE_TYPES: readonly PolicyDocumentType[] = Object.freeze([
  "TERMS",
  "PRIVACY",
  "RISK_DISCLOSURE",
]);

/** D-49: the one checkout checkbox covers Terms, Refund Policy and Risk Disclosure. */
export const CHECKOUT_ACCEPTANCE_TYPES: readonly PolicyDocumentType[] = Object.freeze([
  "TERMS",
  "REFUND",
  "RISK_DISCLOSURE",
]);

export const POLICY_DRAFT_BANNER = "DRAFT — REQUIRES LEGAL REVIEW";

export type PolicyDisplayKind = "PUBLISHED" | "DRAFT" | "NONE";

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

/**
 * What a public policy page shows (L-01): the latest effective published version, or the latest draft
 * while nothing newer than the legacy placeholder is published, or nothing (the page then shows its
 * built-in text, which is still a DRAFT). Only a founder-published version drops the DRAFT banner.
 */
export interface PolicyPageView {
  readonly documentType: PolicyDocumentType;
  readonly display: Readonly<{
    kind: PolicyDisplayKind;
    draftBanner: string | null;
    document: PolicyVersionContent | null;
  }>;
  readonly history: readonly PolicyVersionSummary[];
  readonly upcoming: PolicyVersionSummary | null;
}

export function isPolicyDocumentType(value: string): value is PolicyDocumentType {
  return (POLICY_DOCUMENT_TYPES as readonly string[]).includes(value);
}
