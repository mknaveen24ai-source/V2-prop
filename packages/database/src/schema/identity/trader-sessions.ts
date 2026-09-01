import { sql } from "drizzle-orm";
import { bigint, index, inet, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { users } from "./users.js";

export const traderSessions = pgTable(
  "trader_sessions",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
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
    approxCountry: text("approx_country"),
    approxRegion: text("approx_region"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    lastActiveAt: timestamp("last_active_at", { withTimezone: true }).notNull(),
    lastRefreshAt: timestamp("last_refresh_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    idleExpiresAt: timestamp("idle_expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokeReason: text("revoke_reason"),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (table) => [
    index("trader_sessions_user_revoked_expires_idx").on(
      table.userId,
      table.revokedAt,
      table.expiresAt,
    ),
    index("trader_sessions_refresh_family_idx").on(table.refreshFamilyId),
    index("trader_sessions_device_idx").on(table.deviceId),
    index("trader_sessions_created_ip_idx").on(table.createdIp),
    index("trader_sessions_last_ip_idx").on(table.lastIp),
    index("trader_sessions_last_active_idx").on(table.lastActiveAt.desc()),
  ],
);

export type TraderSession = typeof traderSessions.$inferSelect;
export type NewTraderSession = typeof traderSessions.$inferInsert;
