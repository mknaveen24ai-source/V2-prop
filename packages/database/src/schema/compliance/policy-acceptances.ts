import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  inet,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "../identity/users.js";
import { policyDocuments, type PolicyDocumentType } from "./policy-documents.js";

export const POLICY_ACCEPTANCE_CONTEXTS = [
  "REGISTER",
  "CHECKOUT",
  "REACCEPTANCE",
  "LEGACY_BACKFILL",
] as const;
export type PolicyAcceptanceContext = (typeof POLICY_ACCEPTANCE_CONTEXTS)[number];

/** L-03 (migration 0054): append-only acceptance evidence (one row per acceptance event). Type, version and hash are bound to the
 * document row by a composite foreign key. The only permitted UPDATE is the data-subject erasure
 * workflow nulling ip and user_agent (transaction setting prop_venturas.subject_erasure_id). */
export const policyAcceptances = pgTable(
  "policy_acceptances",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "no action", onUpdate: "no action" }),
    documentId: uuid("document_id").notNull(),
    documentType: text("document_type").$type<PolicyDocumentType>().notNull(),
    version: text("version").notNull(),
    contentSha256: text("content_sha256").notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }).notNull(),
    ip: inet("ip"),
    userAgent: text("user_agent"),
    context: text("context").$type<PolicyAcceptanceContext>().notNull(),
  },
  (table) => [
    foreignKey({
      name: "policy_acceptances_document_binding_fk",
      columns: [table.documentId, table.documentType, table.version, table.contentSha256],
      foreignColumns: [
        policyDocuments.id,
        policyDocuments.documentType,
        policyDocuments.version,
        policyDocuments.contentSha256,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    index("policy_acceptances_document_idx").on(table.documentId),
    index("policy_acceptances_user_document_idx").on(table.userId, table.documentId),
    uniqueIndex("policy_acceptances_once_unique")
      .on(table.userId, table.documentId)
      .where(sql`${table.context} <> 'CHECKOUT'`),
    index("policy_acceptances_user_type_idx").on(
      table.userId,
      table.documentType,
      table.acceptedAt.desc(),
    ),
    check(
      "policy_acceptances_context_check",
      sql`${table.context} IN ('REGISTER', 'CHECKOUT', 'REACCEPTANCE', 'LEGACY_BACKFILL')`,
    ),
    check(
      "policy_acceptances_user_agent_check",
      sql`${table.userAgent} IS NULL OR length(${table.userAgent}) <= 1024`,
    ),
  ],
);

export type PolicyAcceptance = typeof policyAcceptances.$inferSelect;
export type NewPolicyAcceptance = typeof policyAcceptances.$inferInsert;
