import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { challenges } from "../challenges/challenges.js";
import { users } from "../identity/users.js";

export const KYC_TRIGGER_TYPES = ["CHALLENGE", "COMPETITION"] as const;
export const KYC_CASE_STATUSES = [
  "REQUIRED",
  "SUBMITTED",
  "UNDER_REVIEW",
  "RESUBMISSION_REQUIRED",
  "APPROVED",
  "REJECTED",
] as const;

export type KycTriggerType = (typeof KYC_TRIGGER_TYPES)[number];
export type KycCaseStatus = (typeof KYC_CASE_STATUSES)[number];

export const kycCases = pgTable(
  "kyc_cases",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "no action", onUpdate: "no action" }),
    triggerType: text("trigger_type").$type<KycTriggerType>().notNull(),
    sourceChallengeId: uuid("source_challenge_id").references(() => challenges.id, {
      onDelete: "no action",
      onUpdate: "no action",
    }),
    status: text("status").$type<KycCaseStatus>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (table) => [
    uniqueIndex("kyc_cases_challenge_source_unique")
      .on(table.sourceChallengeId)
      .where(sql`${table.triggerType} = 'CHALLENGE'`),
    index("kyc_cases_status_submitted_idx").on(table.status, table.submittedAt),
    index("kyc_cases_user_created_idx").on(table.userId, table.createdAt.desc()),
    check(
      "kyc_cases_trigger_type_check",
      sql`${table.triggerType} IN ('CHALLENGE', 'COMPETITION')`,
    ),
    check(
      "kyc_cases_trigger_source_check",
      sql`(${table.triggerType} = 'CHALLENGE' AND ${table.sourceChallengeId} IS NOT NULL) OR (${table.triggerType} = 'COMPETITION' AND ${table.sourceChallengeId} IS NULL)`,
    ),
    check(
      "kyc_cases_status_check",
      sql`${table.status} IN ('REQUIRED', 'SUBMITTED', 'UNDER_REVIEW', 'RESUBMISSION_REQUIRED', 'APPROVED', 'REJECTED')`,
    ),
  ],
);

export type KycCase = typeof kycCases.$inferSelect;
export type NewKycCase = typeof kycCases.$inferInsert;
