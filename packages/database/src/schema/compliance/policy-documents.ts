import { sql } from "drizzle-orm";
import { check, index, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { adminIdentities } from "../identity/admin-identities.js";

export const POLICY_DOCUMENT_TYPES = [
  "TERMS",
  "PRIVACY",
  "RISK_DISCLOSURE",
  "REFUND",
  "PAYOUT",
] as const;
export type PolicyDocumentType = (typeof POLICY_DOCUMENT_TYPES)[number];

/** Version label of the placeholder rows that stand in for acceptances stored before L-03. */
export const LEGACY_POLICY_VERSION = "legacy-unversioned";

/** L-03 (migration 0054): versioned policy text. Content and its SHA-256 are immutable and bound by
 * CHECK; a draft (published_at NULL) can be published exactly once and never changes afterwards. */
export const policyDocuments = pgTable(
  "policy_documents",
  {
    id: uuid("id").primaryKey(),
    documentType: text("document_type").$type<PolicyDocumentType>().notNull(),
    version: text("version").notNull(),
    title: text("title").notNull(),
    content: text("content").notNull(),
    contentSha256: text("content_sha256").notNull(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    effectiveAt: timestamp("effective_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    createdByAdminId: uuid("created_by_admin_id").references(() => adminIdentities.id, {
      onDelete: "no action",
      onUpdate: "no action",
    }),
  },
  (table) => [
    unique("policy_documents_type_version_unique").on(table.documentType, table.version),
    unique("policy_documents_binding_unique").on(
      table.id,
      table.documentType,
      table.version,
      table.contentSha256,
    ),
    index("policy_documents_current_idx")
      .on(table.documentType, table.effectiveAt.desc(), table.publishedAt.desc())
      .where(sql`${table.publishedAt} IS NOT NULL`),
    index("policy_documents_draft_idx")
      .on(table.documentType, table.createdAt.desc())
      .where(sql`${table.publishedAt} IS NULL`),
    check(
      "policy_documents_type_check",
      sql`${table.documentType} IN ('TERMS', 'PRIVACY', 'RISK_DISCLOSURE', 'REFUND', 'PAYOUT')`,
    ),
    check(
      "policy_documents_version_check",
      sql`${table.version} ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'`,
    ),
    check("policy_documents_title_check", sql`length(${table.title}) BETWEEN 1 AND 200`),
    check("policy_documents_content_check", sql`length(${table.content}) BETWEEN 1 AND 200000`),
    check(
      "policy_documents_content_sha256_check",
      sql`${table.contentSha256} = encode(sha256(convert_to(${table.content}, 'UTF8')), 'hex')`,
    ),
    check(
      "policy_documents_publication_check",
      sql`(${table.publishedAt} IS NULL AND ${table.effectiveAt} IS NULL) OR (${table.publishedAt} IS NOT NULL AND ${table.effectiveAt} IS NOT NULL AND ${table.effectiveAt} >= ${table.publishedAt})`,
    ),
  ],
);

export type PolicyDocument = typeof policyDocuments.$inferSelect;
export type NewPolicyDocument = typeof policyDocuments.$inferInsert;
