import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  date,
  foreignKey,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { adminIdentities } from "../identity/admin-identities.js";
import { users } from "../identity/users.js";

export const DATA_ERASURE_STATUSES = ["REQUESTED", "APPROVED", "REJECTED", "COMPLETED"] as const;
export const DATA_ERASURE_REQUESTERS = ["TRADER", "ADMIN"] as const;

export type DataErasureStatus = (typeof DATA_ERASURE_STATUSES)[number];
export type DataErasureRequester = (typeof DATA_ERASURE_REQUESTERS)[number];

/**
 * L-02 / G-02 (D-11, D-33): a trader or an admin asks, a different admin approves or rejects with
 * a reason, and `public.erase_data_subject()` executes an approved request. Migration 0056 also
 * guards the status path: COMPLETED is reachable only through that function.
 */
export const dataErasureRequests = pgTable(
  "data_erasure_requests",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id").notNull(),
    requestedBy: text("requested_by").$type<DataErasureRequester>().notNull(),
    requestedByAdminId: uuid("requested_by_admin_id"),
    requestNote: text("request_note"),
    status: text("status").$type<DataErasureStatus>().default("REQUESTED").notNull(),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull(),
    reviewedByAdminId: uuid("reviewed_by_admin_id"),
    reviewReason: text("review_reason"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    executedByAdminId: uuid("executed_by_admin_id"),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    /** Records anonymised per table, set by the erasure function: counts only, never values. */
    summary: jsonb("summary")
      .default(sql`'{}'::jsonb`)
      .notNull(),
    financialRetentionUntil: date("financial_retention_until", { mode: "string" }),
    kycRetentionUntil: date("kyc_retention_until", { mode: "string" }),
    kycFilesDeletedAt: timestamp("kyc_files_deleted_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.userId],
      foreignColumns: [users.id],
      name: "data_erasure_requests_user_id_users_id_fk",
    }),
    foreignKey({
      columns: [table.requestedByAdminId],
      foreignColumns: [adminIdentities.id],
      name: "data_erasure_requests_requested_by_admin_id_fk",
    }),
    foreignKey({
      columns: [table.reviewedByAdminId],
      foreignColumns: [adminIdentities.id],
      name: "data_erasure_requests_reviewed_by_admin_id_fk",
    }),
    foreignKey({
      columns: [table.executedByAdminId],
      foreignColumns: [adminIdentities.id],
      name: "data_erasure_requests_executed_by_admin_id_fk",
    }),
    uniqueIndex("data_erasure_requests_one_open_unique")
      .on(table.userId)
      .where(sql`${table.status} IN ('REQUESTED', 'APPROVED')`),
    index("data_erasure_requests_status_idx").on(table.status, table.requestedAt.desc()),
    index("data_erasure_requests_retention_idx")
      .on(table.kycRetentionUntil)
      .where(sql`${table.status} = 'COMPLETED' AND ${table.kycFilesDeletedAt} IS NULL`),
    check(
      "data_erasure_requests_requested_by_check",
      sql`(${table.requestedBy} = 'TRADER' AND ${table.requestedByAdminId} IS NULL)
        OR (${table.requestedBy} = 'ADMIN' AND ${table.requestedByAdminId} IS NOT NULL)`,
    ),
    check(
      "data_erasure_requests_status_check",
      sql`${table.status} IN ('REQUESTED', 'APPROVED', 'REJECTED', 'COMPLETED')`,
    ),
    check(
      "data_erasure_requests_note_check",
      sql`${table.requestNote} IS NULL OR length(${table.requestNote}) <= 2000`,
    ),
    check("data_erasure_requests_summary_check", sql`jsonb_typeof(${table.summary}) = 'object'`),
    check(
      "data_erasure_requests_review_check",
      sql`(${table.status} = 'REQUESTED' AND ${table.reviewedByAdminId} IS NULL AND ${table.reviewReason} IS NULL AND ${table.reviewedAt} IS NULL)
        OR (${table.status} IN ('APPROVED', 'REJECTED', 'COMPLETED') AND ${table.reviewedByAdminId} IS NOT NULL
          AND length(${table.reviewReason}) BETWEEN 20 AND 4000 AND ${table.reviewedAt} IS NOT NULL)`,
    ),
    check(
      "data_erasure_requests_separation_check",
      sql`${table.requestedByAdminId} IS NULL OR ${table.reviewedByAdminId} IS NULL OR ${table.requestedByAdminId} <> ${table.reviewedByAdminId}`,
    ),
    check(
      "data_erasure_requests_completion_check",
      sql`(${table.status} = 'COMPLETED' AND ${table.executedByAdminId} IS NOT NULL AND ${table.completedAt} IS NOT NULL
        AND ${table.financialRetentionUntil} IS NOT NULL AND ${table.kycRetentionUntil} IS NOT NULL)
        OR (${table.status} <> 'COMPLETED' AND ${table.executedByAdminId} IS NULL AND ${table.completedAt} IS NULL
          AND ${table.financialRetentionUntil} IS NULL AND ${table.kycRetentionUntil} IS NULL
          AND ${table.kycFilesDeletedAt} IS NULL)`,
    ),
  ],
);

export type DataErasureRequest = typeof dataErasureRequests.$inferSelect;
export type NewDataErasureRequest = typeof dataErasureRequests.$inferInsert;
