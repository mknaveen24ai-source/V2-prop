import { sql } from "drizzle-orm";
import { bigint, check, index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { kycSubmissions } from "./kyc-submissions.js";

export const KYC_DOCUMENT_TYPES = ["GOVERNMENT_ID", "SELFIE", "PROOF_OF_ADDRESS"] as const;

export type KycDocumentType = (typeof KYC_DOCUMENT_TYPES)[number];

export const kycDocuments = pgTable(
  "kyc_documents",
  {
    id: uuid("id").primaryKey(),
    kycSubmissionId: uuid("kyc_submission_id")
      .notNull()
      .references(() => kycSubmissions.id, {
        onDelete: "no action",
        onUpdate: "no action",
      }),
    documentType: text("document_type").$type<KycDocumentType>().notNull(),
    storageObjectRef: text("storage_object_ref").notNull(),
    contentType: text("content_type").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "bigint" }).notNull(),
    checksum: text("checksum"),
    scanStatus: text("scan_status"),
    uploadedAt: timestamp("uploaded_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("kyc_documents_submission_idx").on(table.kycSubmissionId),
    check(
      "kyc_documents_document_type_check",
      sql`${table.documentType} IN ('GOVERNMENT_ID', 'SELFIE', 'PROOF_OF_ADDRESS')`,
    ),
    check("kyc_documents_size_bytes_check", sql`${table.sizeBytes} > 0`),
  ],
);

export type KycDocument = typeof kycDocuments.$inferSelect;
export type NewKycDocument = typeof kycDocuments.$inferInsert;
