import { sql } from "drizzle-orm";
import { bigint, index, inet, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { supportAgents } from "./support-agents.js";

export const supportSessions = pgTable(
  "support_sessions",
  {
    id: uuid("id").primaryKey(),
    supportAgentId: uuid("support_agent_id")
      .notNull()
      .references(() => supportAgents.id, {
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
    idleExpiresAt: timestamp("idle_expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokeReason: text("revoke_reason"),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (table) => [
    index("support_sessions_agent_revoked_expires_idx").on(
      table.supportAgentId,
      table.revokedAt,
      table.expiresAt,
    ),
    index("support_sessions_refresh_family_idx").on(table.refreshFamilyId),
    index("support_sessions_agent_last_active_idx").on(
      table.supportAgentId,
      table.lastActiveAt.desc(),
    ),
  ],
);

export type SupportSession = typeof supportSessions.$inferSelect;
export type NewSupportSession = typeof supportSessions.$inferInsert;
