import { sql } from "drizzle-orm";
import { check, index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { adminIdentities } from "../identity/admin-identities.js";
import { kycCases } from "./kyc-cases.js";
import { kycReviews } from "./kyc-reviews.js";
import { kycSubmissions } from "./kyc-submissions.js";

export const KYC_SCREENING_OUTCOMES = [
  "NO_MATCH",
  "SANCTIONS_MATCH",
  "PEP_MATCH",
  "POSSIBLE_MATCH",
] as const;
export const KYC_SCREENING_LISTS = [
  "SANCTIONS_OFAC",
  "SANCTIONS_UN",
  "SANCTIONS_EU",
  "SANCTIONS_UK",
  "SANCTIONS_OTHER",
  "PEP",
] as const;

export type KycScreeningOutcome = (typeof KYC_SCREENING_OUTCOMES)[number];
export type KycScreeningList = (typeof KYC_SCREENING_LISTS)[number];

/** F-03 (migration 0054, D-17 / D-42): the founder's recorded sanctions and PEP screening of a KYC
 * submission. Codes only: no names, no free text, no personal data. Append-only. F-04 (D-90): a
 * match applies to the person (all of the user's cases) and stays in force until a strictly later
 * NO_MATCH carrying FALSE_POSITIVE_CLEARED; a match with CONFIRMED_HIT never clears. A later plain
 * NO_MATCH does not clear a match (apps/api compliance/domain/screening-state.ts decides). */
export const kycScreeningAttestations = pgTable(
  "kyc_screening_attestations",
  {
    id: uuid("id").primaryKey(),
    kycCaseId: uuid("kyc_case_id")
      .notNull()
      .references(() => kycCases.id, { onDelete: "no action", onUpdate: "no action" }),
    kycSubmissionId: uuid("kyc_submission_id")
      .notNull()
      .references(() => kycSubmissions.id, { onDelete: "no action", onUpdate: "no action" }),
    kycReviewId: uuid("kyc_review_id").references(() => kycReviews.id, {
      onDelete: "no action",
      onUpdate: "no action",
    }),
    adminId: uuid("admin_id")
      .notNull()
      .references(() => adminIdentities.id, { onDelete: "no action", onUpdate: "no action" }),
    outcome: text("outcome").$type<KycScreeningOutcome>().notNull(),
    listsChecked: text("lists_checked").array().$type<KycScreeningList[]>().notNull(),
    reasonCodes: text("reason_codes")
      .array()
      .default(sql`'{}'::text[]`)
      .notNull(),
    attestedAt: timestamp("attested_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("kyc_screening_attestations_case_idx").on(
      table.kycCaseId,
      table.attestedAt.desc(),
      table.id.desc(),
    ),
    check(
      "kyc_screening_attestations_outcome_check",
      sql`${table.outcome} IN ('NO_MATCH', 'SANCTIONS_MATCH', 'PEP_MATCH', 'POSSIBLE_MATCH')`,
    ),
  ],
);

export type KycScreeningAttestation = typeof kycScreeningAttestations.$inferSelect;
export type NewKycScreeningAttestation = typeof kycScreeningAttestations.$inferInsert;
