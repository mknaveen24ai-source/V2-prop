import { sql } from "drizzle-orm";
import { check, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { supportTickets, type SupportTicketStatus } from "./support-tickets.js";

export const ticketStatusEvents = pgTable(
  "ticket_status_events",
  {
    id: uuid("id").primaryKey(),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => supportTickets.id, { onDelete: "no action", onUpdate: "no action" }),
    fromStatus: text("from_status").$type<SupportTicketStatus>(),
    toStatus: text("to_status").$type<SupportTicketStatus>().notNull(),
    actorType: text("actor_type").notNull(),
    actorId: uuid("actor_id"),
    reason: text("reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    check(
      "ticket_status_events_from_status_check",
      sql`${table.fromStatus} IS NULL OR ${table.fromStatus} IN ('NEW','OPEN','WAITING_ON_CUSTOMER','WAITING_INTERNAL','ESCALATED','RESOLVED','CLOSED')`,
    ),
    check(
      "ticket_status_events_to_status_check",
      sql`${table.toStatus} IN ('NEW','OPEN','WAITING_ON_CUSTOMER','WAITING_INTERNAL','ESCALATED','RESOLVED','CLOSED')`,
    ),
  ],
);

export type TicketStatusEvent = typeof ticketStatusEvents.$inferSelect;
export type NewTicketStatusEvent = typeof ticketStatusEvents.$inferInsert;
