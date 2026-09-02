import { sql } from "drizzle-orm";
import { bigint, check, index, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { supportAgents } from "../identity/support-agents.js";
import { users } from "../identity/users.js";
import { supportTeams } from "./support-teams.js";

export const SUPPORT_TICKET_CATEGORIES = [
  "TRADING",
  "CHALLENGE",
  "ACCOUNT",
  "KYC",
  "PAYOUT",
  "PAYMENT",
  "COMPETITION",
  "TECHNICAL",
  "GENERAL",
] as const;
export const SUPPORT_TICKET_PRIORITIES = ["LOW", "NORMAL", "HIGH", "URGENT"] as const;
export const SUPPORT_TICKET_STATUSES = [
  "NEW",
  "OPEN",
  "WAITING_ON_CUSTOMER",
  "WAITING_INTERNAL",
  "ESCALATED",
  "RESOLVED",
  "CLOSED",
] as const;

export type SupportTicketCategory = (typeof SUPPORT_TICKET_CATEGORIES)[number];
export type SupportTicketPriority = (typeof SUPPORT_TICKET_PRIORITIES)[number];
export type SupportTicketStatus = (typeof SUPPORT_TICKET_STATUSES)[number];

export const supportTickets = pgTable(
  "support_tickets",
  {
    id: uuid("id").primaryKey(),
    publicTicketId: text("public_ticket_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "no action", onUpdate: "no action" }),
    category: text("category").$type<SupportTicketCategory>().notNull(),
    priority: text("priority").$type<SupportTicketPriority>().notNull(),
    status: text("status").$type<SupportTicketStatus>().notNull(),
    assignedAgentId: uuid("assigned_agent_id").references(() => supportAgents.id, {
      onDelete: "no action",
      onUpdate: "no action",
    }),
    teamId: uuid("team_id").references(() => supportTeams.id, {
      onDelete: "no action",
      onUpdate: "no action",
    }),
    subject: text("subject").notNull(),
    firstResponseDueAt: timestamp("first_response_due_at", { withTimezone: true }),
    nextResponseDueAt: timestamp("next_response_due_at", { withTimezone: true }),
    resolutionDueAt: timestamp("resolution_due_at", { withTimezone: true }),
    slaPausedAt: timestamp("sla_paused_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (table) => [
    unique("support_tickets_public_ticket_id_unique").on(table.publicTicketId),
    check(
      "support_tickets_category_check",
      sql`${table.category} IN ('TRADING','CHALLENGE','ACCOUNT','KYC','PAYOUT','PAYMENT','COMPETITION','TECHNICAL','GENERAL')`,
    ),
    check(
      "support_tickets_priority_check",
      sql`${table.priority} IN ('LOW','NORMAL','HIGH','URGENT')`,
    ),
    check(
      "support_tickets_status_check",
      sql`${table.status} IN ('NEW','OPEN','WAITING_ON_CUSTOMER','WAITING_INTERNAL','ESCALATED','RESOLVED','CLOSED')`,
    ),
    check("support_tickets_version_check", sql`${table.version} >= 0`),
    index("support_tickets_status_priority_updated_idx").on(
      table.status,
      table.priority,
      table.updatedAt,
    ),
    index("support_tickets_agent_status_updated_idx").on(
      table.assignedAgentId,
      table.status,
      table.updatedAt,
    ),
    index("support_tickets_team_status_updated_idx").on(
      table.teamId,
      table.status,
      table.updatedAt,
    ),
    index("support_tickets_first_response_due_idx").on(table.firstResponseDueAt),
    index("support_tickets_next_response_due_idx").on(table.nextResponseDueAt),
    index("support_tickets_resolution_due_idx").on(table.resolutionDueAt),
  ],
);

export type SupportTicket = typeof supportTickets.$inferSelect;
export type NewSupportTicket = typeof supportTickets.$inferInsert;
