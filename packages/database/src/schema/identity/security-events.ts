import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  inet,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

export const SECURITY_EVENT_PRINCIPAL_TYPES = ["TRADER", "ADMIN", "SUPPORT"] as const;

export type SecurityEventPrincipalType = (typeof SECURITY_EVENT_PRINCIPAL_TYPES)[number];

export const securityEvents = pgTable(
  "security_events",
  {
    id: uuid("id").primaryKey(),
    principalType: text("principal_type").$type<SecurityEventPrincipalType>().notNull(),
    principalId: uuid("principal_id"),
    sessionId: uuid("session_id"),
    eventType: text("event_type").notNull(),
    ip: inet("ip"),
    deviceId: text("device_id"),
    userAgent: text("user_agent"),
    success: boolean("success"),
    metadata: jsonb("metadata")
      .default(sql`'{}'::jsonb`)
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("security_events_principal_created_idx").on(
      table.principalType,
      table.principalId,
      table.createdAt.desc(),
    ),
    index("security_events_ip_created_idx").on(table.ip, table.createdAt.desc()),
    index("security_events_device_created_idx").on(table.deviceId, table.createdAt.desc()),
    check(
      "security_events_principal_type_check",
      sql`${table.principalType} IN ('TRADER', 'ADMIN', 'SUPPORT')`,
    ),
  ],
);

export type SecurityEvent = typeof securityEvents.$inferSelect;
export type NewSecurityEvent = typeof securityEvents.$inferInsert;
