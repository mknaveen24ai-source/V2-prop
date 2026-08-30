import { sql } from "drizzle-orm";
import { check, index, jsonb, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { adminIdentities } from "../identity/admin-identities.js";
import { kycCases } from "./kyc-cases.js";
import { kycSubmissions } from "./kyc-submissions.js";

export const KYC_REVIEW_DECISIONS = ["APPROVE", "REJECT", "REQUEST_RESUBMISSION"] as const;

export type KycReviewDecision = (typeof KYC_REVIEW_DECISIONS)[number];

export const kycReviews = pgTable(
  "kyc_reviews",
  {
    id: uuid("id").primaryKey(),
    kycCaseId: uuid("kyc_case_id")
      .notNull()
      .references(() => kycCases.id, { onDelete: "no action", onUpdate: "no action" }),
    submissionId: uuid("submission_id")
      .notNull()
      .references(() => kycSubmissions.id, {
        onDelete: "no action",
        onUpdate: "no action",
      }),
    adminId: uuid("admin_id")
      .notNull()
      .references(() => adminIdentities.id, {
        onDelete: "no action",
        onUpdate: "no action",
      }),
    decision: text("decision").$type<KycReviewDecision>().notNull(),
    reason: text("reason").notNull(),
    customerSafeReason: text("customer_safe_reason"),
    requiredCorrections: jsonb("required_corrections")
      .default(sql`'[]'::jsonb`)
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    unique("kyc_reviews_submission_unique").on(table.submissionId),
    index("kyc_reviews_case_created_idx").on(table.kycCaseId, table.createdAt.desc()),
    check(
      "kyc_reviews_decision_check",
      sql`${table.decision} IN ('APPROVE', 'REJECT', 'REQUEST_RESUBMISSION')`,
    ),
  ],
);

export type KycReview = typeof kycReviews.$inferSelect;
export type NewKycReview = typeof kycReviews.$inferInsert;
