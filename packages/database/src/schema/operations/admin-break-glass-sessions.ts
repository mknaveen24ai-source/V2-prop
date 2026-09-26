import { sql } from "drizzle-orm";
import { check, index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { adminIdentities } from "../identity/admin-identities.js";
import { adminSessions } from "../identity/admin-sessions.js";

export const adminBreakGlassSessions = pgTable(
  "admin_break_glass_sessions",
  {
    id: uuid("id").primaryKey(),
    adminId: uuid("admin_id")
      .notNull()
      .references(() => adminIdentities.id),
    adminSessionId: uuid("admin_session_id")
      .notNull()
      .references(() => adminSessions.id),
    reason: text("reason").notNull(),
    requestId: text("request_id").notNull(),
    correlationId: text("correlation_id"),
    activatedAt: timestamp("activated_at", { withTimezone: true }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    index("admin_break_glass_session_active_idx")
      .on(table.adminSessionId, table.expiresAt.desc())
      .where(sql`${table.revokedAt} IS NULL`),
    check("admin_break_glass_reason_check", sql`length(btrim(${table.reason})) >= 3`),
    check("admin_break_glass_expiry_check", sql`${table.expiresAt} > ${table.activatedAt}`),
  ],
);
