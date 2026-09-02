import { sql } from "drizzle-orm";
import { check, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { adminIdentities } from "../identity/admin-identities.js";
import { supportAgents } from "../identity/support-agents.js";
import { supportTickets } from "./support-tickets.js";

export const TICKET_ASSIGNMENT_ACTIONS = [
  "CLAIM",
  "RELEASE",
  "TRANSFER",
  "REASSIGN",
  "OVERRIDE",
] as const;

export type TicketAssignmentAction = (typeof TICKET_ASSIGNMENT_ACTIONS)[number];

export const ticketAssignments = pgTable(
  "ticket_assignments",
  {
    id: uuid("id").primaryKey(),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => supportTickets.id, { onDelete: "no action", onUpdate: "no action" }),
    action: text("action").$type<TicketAssignmentAction>().notNull(),
    fromAgentId: uuid("from_agent_id").references(() => supportAgents.id, {
      onDelete: "no action",
      onUpdate: "no action",
    }),
    toAgentId: uuid("to_agent_id").references(() => supportAgents.id, {
      onDelete: "no action",
      onUpdate: "no action",
    }),
    actorAgentId: uuid("actor_agent_id").references(() => supportAgents.id, {
      onDelete: "no action",
      onUpdate: "no action",
    }),
    actorAdminId: uuid("actor_admin_id").references(() => adminIdentities.id, {
      onDelete: "no action",
      onUpdate: "no action",
    }),
    reason: text("reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    check(
      "ticket_assignments_action_check",
      sql`${table.action} IN ('CLAIM','RELEASE','TRANSFER','REASSIGN','OVERRIDE')`,
    ),
  ],
);

export type TicketAssignment = typeof ticketAssignments.$inferSelect;
export type NewTicketAssignment = typeof ticketAssignments.$inferInsert;
