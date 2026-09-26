import { sql } from "drizzle-orm";
import { check, index, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { adminIdentities } from "../identity/admin-identities.js";
import { kycDocuments } from "./kyc-documents.js";

export const kycDocumentAccessTokens = pgTable(
  "kyc_document_access_tokens",
  {
    id: uuid("id").primaryKey(),
    tokenHash: text("token_hash").notNull(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => kycDocuments.id, { onDelete: "no action", onUpdate: "no action" }),
    adminId: uuid("admin_id")
      .notNull()
      .references(() => adminIdentities.id, { onDelete: "no action", onUpdate: "no action" }),
    adminSessionId: uuid("admin_session_id").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    unique("kyc_document_access_tokens_hash_unique").on(table.tokenHash),
    index("kyc_document_access_tokens_expiry_idx").on(table.expiresAt),
    check("kyc_document_access_tokens_hash_check", sql`length(${table.tokenHash}) = 64`),
  ],
);

export type KycDocumentAccessToken = typeof kycDocumentAccessTokens.$inferSelect;
export type NewKycDocumentAccessToken = typeof kycDocumentAccessTokens.$inferInsert;
