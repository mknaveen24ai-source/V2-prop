import { isIP } from "node:net";
import { randomUUID } from "node:crypto";
import type { DatabaseTransaction, QueryResultRow } from "@propfirm/database";
import {
  LEGACY_POLICY_VERSION,
  type PolicyDocumentType,
  type PolicyPageView,
  type PolicyVersionContent,
  type PolicyVersionSummary,
} from "../domain/index.js";

type Executor = Pick<DatabaseTransaction, "query">;

interface DocumentRow extends QueryResultRow {
  readonly id: string;
  readonly document_type: PolicyDocumentType;
  readonly version: string;
  readonly title: string;
  readonly content_sha256: string;
  readonly published_at: Date | null;
  readonly effective_at: Date | null;
  readonly created_at: Date;
}

interface DocumentContentRow extends DocumentRow {
  readonly content: string;
}

const SUMMARY_COLUMNS =
  "id,document_type,version,title,content_sha256,published_at,effective_at,created_at";

export function summarize(row: DocumentRow): PolicyVersionSummary {
  return Object.freeze({
    id: row.id,
    documentType: row.document_type,
    version: row.version,
    title: row.title,
    contentSha256: row.content_sha256,
    publishedAt: row.published_at?.toISOString() ?? null,
    effectiveAt: row.effective_at?.toISOString() ?? null,
    createdAt: row.created_at.toISOString(),
    legacy: row.version === LEGACY_POLICY_VERSION,
  });
}

function withContent(row: DocumentContentRow): PolicyVersionContent {
  return Object.freeze({ ...summarize(row), content: row.content });
}

/** The client address as `inet` text, or null when it is missing or not an IP address. */
export function acceptanceIp(ip: string | undefined): string | null {
  return ip !== undefined && isIP(ip) !== 0 && !ip.includes("%") ? ip : null;
}

export function acceptanceUserAgent(userAgent: string | undefined): string | null {
  const trimmed = userAgent?.trim() ?? "";
  return trimmed.length === 0 ? null : trimmed.slice(0, 512);
}

export interface CurrentPolicyDocument {
  readonly id: string;
  readonly documentType: PolicyDocumentType;
  readonly version: string;
  readonly title: string;
  readonly contentSha256: string;
  readonly effectiveAt: string;
}

/** The published version of each requested type with the latest effective_at that has passed. */
export async function currentPublishedDocuments(
  executor: Executor,
  types: readonly PolicyDocumentType[],
  now: Date,
): Promise<readonly CurrentPolicyDocument[]> {
  const result = await executor.query<DocumentRow>(
    `SELECT DISTINCT ON (document_type) ${SUMMARY_COLUMNS}
       FROM policy_documents
      WHERE published_at IS NOT NULL AND effective_at<=$2 AND document_type=ANY($1::text[])
      ORDER BY document_type,effective_at DESC,published_at DESC,id DESC`,
    [types, now],
  );
  return result.rows.map((row) => ({
    id: row.id,
    documentType: row.document_type,
    version: row.version,
    title: row.title,
    contentSha256: row.content_sha256,
    effectiveAt: (row.effective_at as Date).toISOString(),
  }));
}

export interface PolicyAcceptanceStatus extends CurrentPolicyDocument {
  readonly accepted: boolean;
}

/**
 * For each requested type: the current version and whether the user has accepted it. While the
 * current version is the legacy placeholder, the profile's `*_accepted_at` counts as accepted, so
 * existing users and fixtures are not blocked until a real version is published (D-09).
 */
export async function acceptanceStatus(
  executor: Executor,
  userId: string,
  types: readonly PolicyDocumentType[],
  now: Date,
): Promise<readonly PolicyAcceptanceStatus[]> {
  const result = await executor.query<DocumentRow & { accepted: boolean }>(
    `WITH current_documents AS (
       SELECT DISTINCT ON (document_type) ${SUMMARY_COLUMNS}
         FROM policy_documents
        WHERE published_at IS NOT NULL AND effective_at<=$3 AND document_type=ANY($2::text[])
        ORDER BY document_type,effective_at DESC,published_at DESC,id DESC
     )
     SELECT document.*,
            (EXISTS (SELECT 1 FROM policy_acceptances acceptance
                      WHERE acceptance.user_id=$1 AND acceptance.document_id=document.id)
             OR (document.version=$4 AND CASE document.document_type
                   WHEN 'TERMS' THEN profile.terms_accepted_at
                   WHEN 'PRIVACY' THEN profile.privacy_accepted_at
                   WHEN 'RISK_DISCLOSURE' THEN profile.risk_disclosure_accepted_at
                 END IS NOT NULL)) AS accepted
       FROM current_documents document
       LEFT JOIN trader_profiles profile ON profile.user_id=$1
      ORDER BY document.document_type`,
    [userId, types, now, LEGACY_POLICY_VERSION],
  );
  return result.rows.map((row) => ({
    id: row.id,
    documentType: row.document_type,
    version: row.version,
    title: row.title,
    contentSha256: row.content_sha256,
    effectiveAt: (row.effective_at as Date).toISOString(),
    accepted: row.accepted,
  }));
}

export interface RecordAcceptancesInput {
  readonly userId: string;
  readonly documentIds: readonly string[];
  readonly context: "REGISTER" | "CHECKOUT" | "REACCEPTANCE";
  readonly acceptedAt: Date;
  readonly ip: string | undefined;
  readonly userAgent: string | undefined;
}

/** Inserts one acceptance row per document (type, version and hash are read from the document). */
export async function recordAcceptances(
  executor: Executor,
  input: RecordAcceptancesInput,
): Promise<number> {
  if (input.documentIds.length === 0) return 0;
  const ip = acceptanceIp(input.ip);
  const userAgent = acceptanceUserAgent(input.userAgent);
  let recorded = 0;
  for (const documentId of input.documentIds) {
    const result = await executor.query(
      `INSERT INTO policy_acceptances
         (id,user_id,document_id,document_type,version,content_sha256,accepted_at,ip,user_agent,context)
       SELECT $1,$2,id,document_type,version,content_sha256,$4,$5::inet,$6,$7
         FROM policy_documents WHERE id=$3 AND published_at IS NOT NULL
       ON CONFLICT (user_id,document_id) WHERE context<>'CHECKOUT' DO NOTHING`,
      [randomUUID(), input.userId, documentId, input.acceptedAt, ip, userAgent, input.context],
    );
    recorded += result.rowCount ?? 0;
  }
  return recorded;
}

/**
 * Records acceptance of the current published version of each type (types with no published
 * version are skipped). Used at registration and at checkout, where the user accepted what the
 * pages currently show.
 */
export async function recordCurrentAcceptances(
  executor: Executor,
  input: Omit<RecordAcceptancesInput, "documentIds"> & {
    readonly types: readonly PolicyDocumentType[];
  },
): Promise<readonly CurrentPolicyDocument[]> {
  const current = await currentPublishedDocuments(executor, input.types, input.acceptedAt);
  await recordAcceptances(executor, {
    userId: input.userId,
    documentIds: current.map((document) => document.id),
    context: input.context,
    acceptedAt: input.acceptedAt,
    ip: input.ip,
    userAgent: input.userAgent,
  });
  return current;
}

/** The public page view (L-01) for one document type. */
export async function policyPageView(
  executor: Executor,
  documentType: PolicyDocumentType,
  now: Date,
): Promise<PolicyPageView> {
  const [published, draft, history, upcoming] = await Promise.all([
    executor.query<DocumentContentRow>(
      `SELECT ${SUMMARY_COLUMNS},content FROM policy_documents
        WHERE document_type=$1 AND published_at IS NOT NULL AND effective_at<=$2 AND version<>$3
        ORDER BY effective_at DESC,published_at DESC,id DESC LIMIT 1`,
      [documentType, now, LEGACY_POLICY_VERSION],
    ),
    executor.query<DocumentContentRow>(
      `SELECT ${SUMMARY_COLUMNS},content FROM policy_documents
        WHERE document_type=$1 AND published_at IS NULL
        ORDER BY created_at DESC,id DESC LIMIT 1`,
      [documentType],
    ),
    executor.query<DocumentRow>(
      `SELECT ${SUMMARY_COLUMNS} FROM policy_documents
        WHERE document_type=$1 AND published_at IS NOT NULL AND effective_at<=$2
        ORDER BY effective_at DESC,published_at DESC,id DESC`,
      [documentType, now],
    ),
    executor.query<DocumentRow>(
      `SELECT ${SUMMARY_COLUMNS} FROM policy_documents
        WHERE document_type=$1 AND published_at IS NOT NULL AND effective_at>$2
        ORDER BY effective_at ASC LIMIT 1`,
      [documentType, now],
    ),
  ]);
  const publishedRow = published.rows[0];
  const draftRow = draft.rows[0];
  const kind = publishedRow !== undefined ? "PUBLISHED" : draftRow !== undefined ? "DRAFT" : "NONE";
  const shown = publishedRow ?? draftRow;
  return Object.freeze({
    documentType,
    display: Object.freeze({
      kind,
      draftBanner: kind === "PUBLISHED" ? null : "DRAFT — REQUIRES LEGAL REVIEW",
      document: shown === undefined ? null : withContent(shown),
    }),
    history: Object.freeze(history.rows.map(summarize)),
    upcoming: upcoming.rows[0] === undefined ? null : summarize(upcoming.rows[0]),
  });
}

/** One effective published version, for the version-history links. */
export async function publishedVersion(
  executor: Executor,
  documentType: PolicyDocumentType,
  version: string,
  now: Date,
): Promise<PolicyVersionContent | null> {
  const result = await executor.query<DocumentContentRow>(
    `SELECT ${SUMMARY_COLUMNS},content FROM policy_documents
      WHERE document_type=$1 AND version=$2 AND published_at IS NOT NULL AND effective_at<=$3`,
    [documentType, version, now],
  );
  const row = result.rows[0];
  return row === undefined ? null : withContent(row);
}

export interface AdminPolicyRow extends PolicyVersionSummary {
  readonly status: "DRAFT" | "PUBLISHED" | "SCHEDULED";
  readonly createdByAdminId: string | null;
  readonly acceptanceCount: string;
}

export async function adminListPolicies(
  executor: Executor,
  now: Date,
  documentType?: PolicyDocumentType,
): Promise<readonly AdminPolicyRow[]> {
  const result = await executor.query<
    DocumentRow & { created_by_admin_id: string | null; acceptance_count: string }
  >(
    `SELECT document.id,document.document_type,document.version,document.title,
            document.content_sha256,document.published_at,document.effective_at,document.created_at,
            document.created_by_admin_id,
            (SELECT COUNT(*) FROM policy_acceptances acceptance
              WHERE acceptance.document_id=document.id)::text AS acceptance_count
       FROM policy_documents document
      WHERE ($1::text IS NULL OR document.document_type=$1)
      ORDER BY document.document_type,document.created_at DESC,document.id DESC`,
    [documentType ?? null],
  );
  return result.rows.map((row) =>
    Object.freeze({
      ...summarize(row),
      status:
        row.published_at === null
          ? ("DRAFT" as const)
          : (row.effective_at as Date) > now
            ? ("SCHEDULED" as const)
            : ("PUBLISHED" as const),
      createdByAdminId: row.created_by_admin_id,
      acceptanceCount: row.acceptance_count,
    }),
  );
}

export async function adminGetPolicy(
  executor: Executor,
  id: string,
): Promise<PolicyVersionContent | null> {
  const result = await executor.query<DocumentContentRow>(
    `SELECT ${SUMMARY_COLUMNS},content FROM policy_documents WHERE id=$1`,
    [id],
  );
  const row = result.rows[0];
  return row === undefined ? null : withContent(row);
}

export async function insertDraft(
  executor: Executor,
  input: {
    readonly documentType: PolicyDocumentType;
    readonly version: string;
    readonly title: string;
    readonly content: string;
    readonly adminId: string;
    readonly createdAt: Date;
  },
): Promise<PolicyVersionSummary> {
  const result = await executor.query<DocumentRow>(
    `INSERT INTO policy_documents
       (id,document_type,version,title,content,content_sha256,published_at,effective_at,created_at,
        created_by_admin_id)
     VALUES ($1,$2,$3,$4,$5,encode(sha256(convert_to($5::text,'UTF8')),'hex'),NULL,NULL,$6,$7)
     RETURNING ${SUMMARY_COLUMNS}`,
    [
      randomUUID(),
      input.documentType,
      input.version,
      input.title,
      input.content,
      input.createdAt,
      input.adminId,
    ],
  );
  return summarize(result.rows[0] as DocumentRow);
}
