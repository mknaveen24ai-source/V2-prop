import { sql } from "drizzle-orm";
import { check, index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { adminIdentities } from "../identity/admin-identities.js";

export const RULE_AUDIT_SCOPES = ["FUTURE_ONLY", "ACTIVE_AND_FUTURE", "SPECIFIC_ACCOUNTS"] as const;
export type RuleAuditScope = (typeof RULE_AUDIT_SCOPES)[number];

export const ruleAuditHistory = pgTable(
  "rule_audit_history",
  {
    id: uuid("id").primaryKey(),
    adminId: uuid("admin_id")
      .notNull()
      .references(() => adminIdentities.id, { onDelete: "no action", onUpdate: "no action" }),
    targetEntity: text("target_entity").notNull(),
    attributeName: text("attribute_name").notNull(),
    oldValue: jsonb("old_value").notNull(),
    newValue: jsonb("new_value").notNull(),
    reason: text("reason").notNull(),
    effectiveTimestamp: timestamp("effective_timestamp", { withTimezone: true }).notNull(),
    affectedScope: text("affected_scope").$type<RuleAuditScope>().notNull(),
    ruleVersion: integer("rule_version").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("rule_audit_history_target_created_idx").on(table.targetEntity, table.createdAt.desc()),
    index("rule_audit_history_admin_created_idx").on(table.adminId, table.createdAt.desc()),
    check("rule_audit_history_target_check", sql`length(btrim(${table.targetEntity})) > 0`),
    check("rule_audit_history_attribute_check", sql`length(btrim(${table.attributeName})) > 0`),
    check("rule_audit_history_reason_check", sql`length(btrim(${table.reason})) > 0`),
    check(
      "rule_audit_history_scope_check",
      sql`${table.affectedScope} IN ('FUTURE_ONLY', 'ACTIVE_AND_FUTURE', 'SPECIFIC_ACCOUNTS')`,
    ),
    check("rule_audit_history_version_check", sql`${table.ruleVersion} >= 1`),
  ],
);

export type RuleAuditHistory = typeof ruleAuditHistory.$inferSelect;
export type NewRuleAuditHistory = typeof ruleAuditHistory.$inferInsert;
