import { sql } from "drizzle-orm";
import { check, integer, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { kycCases } from "./kyc-cases.js";

export const kycSubmissions = pgTable(
  "kyc_submissions",
  {
    id: uuid("id").primaryKey(),
    kycCaseId: uuid("kyc_case_id")
      .notNull()
      .references(() => kycCases.id, { onDelete: "no action", onUpdate: "no action" }),
    submissionNumber: integer("submission_number").notNull(),
    firstNameEncrypted: text("first_name_encrypted").notNull(),
    lastNameEncrypted: text("last_name_encrypted").notNull(),
    dateOfBirthEncrypted: text("date_of_birth_encrypted").notNull(),
    residentialAddressEncrypted: text("residential_address_encrypted").notNull(),
    countryCode: text("country_code").notNull(),
    phoneEncrypted: text("phone_encrypted").notNull(),
    submittedAt: timestamp("submitted_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    unique("kyc_submissions_case_number_unique").on(table.kycCaseId, table.submissionNumber),
    check("kyc_submissions_number_check", sql`${table.submissionNumber} >= 1`),
  ],
);

export type KycSubmission = typeof kycSubmissions.$inferSelect;
export type NewKycSubmission = typeof kycSubmissions.$inferInsert;
