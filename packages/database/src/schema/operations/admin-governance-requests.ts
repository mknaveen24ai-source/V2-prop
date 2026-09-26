import { sql } from "drizzle-orm";
import { check, index, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { adminIdentities } from "../identity/admin-identities.js";

export const ADMIN_GOVERNANCE_ACTION_TYPES = ["ADMIN_ACCESS_REVIEW", "FORCE_SET_BALANCE"] as const;
export const ADMIN_GOVERNANCE_STATUSES = ["REQUESTED", "APPROVED", "REJECTED"] as const;
export const ADMIN_GOVERNANCE_EXECUTION_STATUSES = [
  "NOT_STARTED",
  "AWAITING_EXECUTION",
  "EXECUTED",
] as const;

export type AdminGovernanceActionType = (typeof ADMIN_GOVERNANCE_ACTION_TYPES)[number];
export type AdminGovernanceStatus = (typeof ADMIN_GOVERNANCE_STATUSES)[number];
export type AdminGovernanceExecutionStatus = (typeof ADMIN_GOVERNANCE_EXECUTION_STATUSES)[number];

export const adminGovernanceRequests = pgTable(
  "admin_governance_requests",
  {
    id: uuid("id").primaryKey(),
    requesterAdminId: uuid("requester_admin_id")
      .notNull()
      .references(() => adminIdentities.id, { onDelete: "no action", onUpdate: "no action" }),
    actionType: text("action_type").$type<AdminGovernanceActionType>().notNull(),
    targetType: text("target_type").notNull(),
    targetId: text("target_id").notNull(),
    reason: text("reason").notNull(),
    payload: jsonb("payload")
      .default(sql`'{}'::jsonb`)
      .notNull(),
    status: text("status").$type<AdminGovernanceStatus>().notNull(),
    executionStatus: text("execution_status").$type<AdminGovernanceExecutionStatus>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    approverAdminId: uuid("approver_admin_id").references(() => adminIdentities.id, {
      onDelete: "no action",
      onUpdate: "no action",
    }),
    decisionReason: text("decision_reason"),
    decisionAt: timestamp("decision_at", { withTimezone: true }),
  },
  (table) => [
    index("admin_governance_status_created_idx").on(table.status, table.createdAt.desc()),
    check(
      "admin_governance_action_type_check",
      sql`${table.actionType} IN ('ADMIN_ACCESS_REVIEW', 'FORCE_SET_BALANCE')`,
    ),
    check(
      "admin_governance_status_check",
      sql`${table.status} IN ('REQUESTED', 'APPROVED', 'REJECTED')`,
    ),
    check(
      "admin_governance_execution_status_check",
      sql`${table.executionStatus} IN ('NOT_STARTED', 'AWAITING_EXECUTION', 'EXECUTED')`,
    ),
    check(
      "admin_governance_distinct_approver_check",
      sql`${table.approverAdminId} IS NULL OR ${table.approverAdminId} <> ${table.requesterAdminId}`,
    ),
  ],
);

export type AdminGovernanceRequest = typeof adminGovernanceRequests.$inferSelect;
export type NewAdminGovernanceRequest = typeof adminGovernanceRequests.$inferInsert;
