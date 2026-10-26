import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "../identity/users.js";

export const DATA_EXPORT_STATUSES = [
  "REQUESTED",
  "PROCESSING",
  "READY",
  "EXPIRED",
  "FAILED",
] as const;

export type DataExportStatus = (typeof DATA_EXPORT_STATUSES)[number];

/**
 * L-02 (D-46): one asynchronous personal-data export per trader at a time. The ZIP is encrypted
 * at rest (AES-256-GCM); this row holds only the random file name, the digest of the encrypted
 * file and the 7-day expiry. Migration 0056.
 */
export const dataExportRequests = pgTable(
  "data_export_requests",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id").notNull(),
    status: text("status").$type<DataExportStatus>().default("REQUESTED").notNull(),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull(),
    processingStartedAt: timestamp("processing_started_at", { withTimezone: true }),
    attemptCount: integer("attempt_count").default(0).notNull(),
    readyAt: timestamp("ready_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    storageFileName: text("storage_file_name"),
    encryptedSizeBytes: bigint("encrypted_size_bytes", { mode: "bigint" }),
    encryptedSha256: text("encrypted_sha256"),
    encryptionKeyId: text("encryption_key_id"),
    failureCode: text("failure_code"),
    fileDeletedAt: timestamp("file_deleted_at", { withTimezone: true }),
    downloadCount: integer("download_count").default(0).notNull(),
    lastDownloadedAt: timestamp("last_downloaded_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.userId],
      foreignColumns: [users.id],
      name: "data_export_requests_user_id_users_id_fk",
    }),
    uniqueIndex("data_export_requests_one_in_flight_unique")
      .on(table.userId)
      .where(sql`${table.status} IN ('REQUESTED', 'PROCESSING')`),
    index("data_export_requests_user_idx").on(table.userId, table.requestedAt.desc()),
    index("data_export_requests_due_idx").on(table.status, table.requestedAt, table.expiresAt),
    check(
      "data_export_requests_status_check",
      sql`${table.status} IN ('REQUESTED', 'PROCESSING', 'READY', 'EXPIRED', 'FAILED')`,
    ),
    check(
      "data_export_requests_attempts_check",
      sql`${table.attemptCount} >= 0 AND ${table.downloadCount} >= 0`,
    ),
    check(
      "data_export_requests_file_name_check",
      sql`${table.storageFileName} IS NULL OR ${table.storageFileName} ~ '^[0-9a-f]{32}\\.zip\\.enc$'`,
    ),
    check(
      "data_export_requests_sha_check",
      sql`${table.encryptedSha256} IS NULL OR ${table.encryptedSha256} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "data_export_requests_size_check",
      sql`${table.encryptedSizeBytes} IS NULL OR ${table.encryptedSizeBytes} > 0`,
    ),
    check(
      "data_export_requests_ready_check",
      sql`(${table.status} IN ('READY', 'EXPIRED') AND ${table.readyAt} IS NOT NULL AND ${table.expiresAt} IS NOT NULL
        AND ${table.storageFileName} IS NOT NULL AND ${table.encryptedSizeBytes} IS NOT NULL
        AND ${table.encryptedSha256} IS NOT NULL AND ${table.encryptionKeyId} IS NOT NULL)
        OR (${table.status} NOT IN ('READY', 'EXPIRED') AND ${table.readyAt} IS NULL AND ${table.expiresAt} IS NULL)`,
    ),
    check(
      "data_export_requests_lifetime_check",
      sql`${table.expiresAt} IS NULL OR (${table.expiresAt} > ${table.readyAt} AND ${table.expiresAt} <= ${table.readyAt} + interval '7 days')`,
    ),
    check(
      "data_export_requests_failed_check",
      sql`(${table.status} = 'FAILED') = (${table.failureCode} IS NOT NULL)`,
    ),
  ],
);

export type DataExportRequest = typeof dataExportRequests.$inferSelect;
export type NewDataExportRequest = typeof dataExportRequests.$inferInsert;
