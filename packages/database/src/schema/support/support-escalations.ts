import { sql } from "drizzle-orm";
import { check, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { supportAgents } from "../identity/support-agents.js";
import { supportTickets } from "./support-tickets.js";

export const SUPPORT_ESCALATION_STATUSES = ["OPEN", "RESOLVED", "CANCELLED"] as const;
export type SupportEscalationStatus = (typeof SUPPORT_ESCALATION_STATUSES)[number];

export const supportEscalations = pgTable(
  "support_escalations",
  {
    id: uuid("id").primaryKey(),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => supportTickets.id, { onDelete: "no action", onUpdate: "no action" }),
    targetType: text("target_type").$type<"SUPER_ADMIN">().notNull(),
    targetKey: text("target_key").notNull(),
    reason: text("reason").notNull(),
    summary: text("summary").notNull(),
    status: text("status").$type<SupportEscalationStatus>().notNull(),
    createdByAgentId: uuid("created_by_agent_id")
      .notNull()
      .references(() => supportAgents.id, { onDelete: "no action", onUpdate: "no action" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolution: text("resolution"),
  },
  (table) => [
    check("support_escalations_target_type_check", sql`${table.targetType} = 'SUPER_ADMIN'`),
    check(
      "support_escalations_status_check",
      sql`${table.status} IN ('OPEN','RESOLVED','CANCELLED')`,
    ),
    check("support_escalations_reason_check", sql`length(btrim(${table.reason})) > 0`),
    check("support_escalations_summary_check", sql`length(btrim(${table.summary})) > 0`),
  ],
);

export type SupportEscalation = typeof supportEscalations.$inferSelect;
export type NewSupportEscalation = typeof supportEscalations.$inferInsert;
