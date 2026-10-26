import snapshot from "./policy-snapshot.json";

/**
 * L-01: the published Terms, Privacy, Risk Disclosure, Refund and Payout documents.
 *
 * This site is static under a strict CSP (`connect-src 'none'`), so it never fetches policy text
 * in the browser. The founder copies the PUBLISHED versions from the API into
 * `policy-snapshot.json` with `pnpm --filter @propfirm/marketing policies:sync` and rebuilds.
 * Until a document is published there, its page shows the built-in text marked
 * DRAFT — REQUIRES LEGAL REVIEW. Drafts are never copied here.
 */
export const POLICY_TYPES = ["TERMS", "PRIVACY", "RISK_DISCLOSURE", "REFUND", "PAYOUT"] as const;
export type PolicyType = (typeof POLICY_TYPES)[number];

export const DRAFT_MARKER = "DRAFT — REQUIRES LEGAL REVIEW";

export interface PolicyVersionRef {
  readonly version: string;
  readonly effectiveAt: string;
}

export interface PublishedPolicy extends PolicyVersionRef {
  readonly documentType: PolicyType;
  readonly title: string;
  readonly content: string;
  readonly contentSha256: string;
  readonly publishedAt: string;
  readonly history: readonly PolicyVersionRef[];
}

const VERSION = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const LEGACY_VERSION = "legacy-unversioned";

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isoDate = (value: unknown): value is string =>
  typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}T/.test(value) &&
  !Number.isNaN(Date.parse(value));
const versionLabel = (value: unknown): value is string =>
  typeof value === "string" && VERSION.test(value) && value !== LEGACY_VERSION;

function parseHistory(value: unknown): readonly PolicyVersionRef[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown) =>
    record(entry) && versionLabel(entry["version"]) && isoDate(entry["effectiveAt"])
      ? [{ version: entry["version"], effectiveAt: entry["effectiveAt"] }]
      : [],
  );
}

/**
 * Reads a snapshot defensively: an entry that is malformed, empty or of the wrong type is ignored,
 * so the page falls back to its DRAFT text rather than showing questionable wording.
 */
export function parsePolicySnapshot(raw: unknown): Partial<Record<PolicyType, PublishedPolicy>> {
  const documents = record(raw) && record(raw["documents"]) ? raw["documents"] : {};
  const parsed: Partial<Record<PolicyType, PublishedPolicy>> = {};
  for (const type of POLICY_TYPES) {
    const entry = documents[type];
    if (!record(entry)) continue;
    const { version, title, content, contentSha256, publishedAt, effectiveAt } = entry;
    if (
      versionLabel(version) &&
      typeof title === "string" &&
      title.trim().length > 0 &&
      title.length <= 200 &&
      typeof content === "string" &&
      content.trim().length > 0 &&
      content.length <= 200_000 &&
      typeof contentSha256 === "string" &&
      SHA256.test(contentSha256) &&
      isoDate(publishedAt) &&
      isoDate(effectiveAt)
    ) {
      parsed[type] = {
        documentType: type,
        version,
        title,
        content,
        contentSha256,
        publishedAt,
        effectiveAt,
        history: parseHistory(entry["history"]),
      };
    }
  }
  return parsed;
}

const published = parsePolicySnapshot(snapshot);

/** The published document for a page, or null while only the built-in DRAFT text exists. */
export function publishedPolicy(type: PolicyType): PublishedPolicy | null {
  return published[type] ?? null;
}
