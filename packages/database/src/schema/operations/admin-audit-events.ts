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

export const ADMIN_AUDIT_SURFACES = ["ADMIN", "SUPPORT"] as const;
export const ADMIN_AUDIT_ACTOR_ROLES = [
  "ADMIN",
  "SUPER_ADMIN",
  "SUPPORT_AGENT",
  "UNAUTHENTICATED",
] as const;

export type AdminAuditSurface = (typeof ADMIN_AUDIT_SURFACES)[number];
export type AdminAuditActorRole = (typeof ADMIN_AUDIT_ACTOR_ROLES)[number];

/** O-02 (migration 0051): the single append-only administrative audit trail. Written in the same
 * transaction as each admin/support action; UPDATE, DELETE and TRUNCATE are refused by trigger. */
export const adminAuditEvents = pgTable(
  "admin_audit_events",
  {
    id: uuid("id").primaryKey(),
    occurredAt: timestamp("occurred_at", { withTimezone: true })
      .default(sql`clock_timestamp()`)
      .notNull(),
    surface: text("surface").$type<AdminAuditSurface>().notNull(),
    actorId: uuid("actor_id"),
    actorRole: text("actor_role").$type<AdminAuditActorRole>().notNull(),
    action: text("action").notNull(),
    targetType: text("target_type").notNull(),
    targetId: text("target_id"),
    before: jsonb("before"),
    after: jsonb("after"),
    ip: inet("ip"),
    userAgent: text("user_agent"),
    requestId: text("request_id").notNull(),
    recordedInTransaction: boolean("recorded_in_transaction").notNull(),
  },
  (table) => [
    index("admin_audit_events_occurred_idx").on(table.occurredAt.desc(), table.id.desc()),
    index("admin_audit_events_actor_idx").on(table.actorId, table.occurredAt.desc()),
    index("admin_audit_events_action_idx").on(table.action, table.occurredAt.desc()),
    index("admin_audit_events_target_idx").on(
      table.targetType,
      table.targetId,
      table.occurredAt.desc(),
    ),
    index("admin_audit_events_request_idx").on(table.requestId),
    check("admin_audit_events_surface_check", sql`${table.surface} IN ('ADMIN', 'SUPPORT')`),
    check(
      "admin_audit_events_actor_role_check",
      sql`${table.actorRole} IN ('ADMIN', 'SUPER_ADMIN', 'SUPPORT_AGENT', 'UNAUTHENTICATED')`,
    ),
    check(
      "admin_audit_events_actor_check",
      sql`${table.actorId} IS NOT NULL OR ${table.actorRole} = 'UNAUTHENTICATED'`,
    ),
    check("admin_audit_events_action_check", sql`length(${table.action}) BETWEEN 1 AND 120`),
    check(
      "admin_audit_events_target_type_check",
      sql`length(${table.targetType}) BETWEEN 1 AND 120`,
    ),
    check("admin_audit_events_request_id_check", sql`length(${table.requestId}) BETWEEN 1 AND 200`),
  ],
);

export type AdminAuditEvent = typeof adminAuditEvents.$inferSelect;
export type NewAdminAuditEvent = typeof adminAuditEvents.$inferInsert;
