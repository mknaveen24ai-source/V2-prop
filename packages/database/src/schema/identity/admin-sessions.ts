import { sql } from "drizzle-orm";
import { bigint, index, inet, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { adminIdentities } from "./admin-identities.js";

export const adminSessions = pgTable(
  "admin_sessions",
  {
    id: uuid("id").primaryKey(),
    adminId: uuid("admin_id")
      .notNull()
      .references(() => adminIdentities.id, {
        onDelete: "no action",
        onUpdate: "no action",
      }),
    deviceId: text("device_id"),
    refreshFamilyId: uuid("refresh_family_id").notNull(),
    refreshSecretHash: text("refresh_secret_hash").notNull(),
    previousRefreshSecretHash: text("previous_refresh_secret_hash"),
    previousRefreshRotatedAt: timestamp("previous_refresh_rotated_at", { withTimezone: true }),
    rotationCounter: bigint("rotation_counter", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
    tokenVersion: bigint("token_version", { mode: "bigint" }).notNull(),
    createdIp: inet("created_ip"),
    lastIp: inet("last_ip"),
    userAgent: text("user_agent"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    lastActiveAt: timestamp("last_active_at", { withTimezone: true }).notNull(),
    lastRefreshAt: timestamp("last_refresh_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    idleExpiresAt: timestamp("idle_expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokeReason: text("revoke_reason"),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (table) => [
    index("admin_sessions_admin_revoked_expires_idx").on(
      table.adminId,
      table.revokedAt,
      table.expiresAt,
    ),
    index("admin_sessions_refresh_family_idx").on(table.refreshFamilyId),
    index("admin_sessions_admin_last_active_idx").on(table.adminId, table.lastActiveAt.desc()),
  ],
);

export type AdminSession = typeof adminSessions.$inferSelect;
export type NewAdminSession = typeof adminSessions.$inferInsert;
