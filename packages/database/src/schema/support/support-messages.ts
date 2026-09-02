import { sql } from "drizzle-orm";
import { check, index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { supportTickets } from "./support-tickets.js";

export const SUPPORT_MESSAGE_AUTHOR_TYPES = ["TRADER", "SUPPORT", "SYSTEM"] as const;
export const SUPPORT_MESSAGE_VISIBILITIES = ["CUSTOMER_VISIBLE", "INTERNAL_NOTE"] as const;

export type SupportMessageAuthorType = (typeof SUPPORT_MESSAGE_AUTHOR_TYPES)[number];
export type SupportMessageVisibility = (typeof SUPPORT_MESSAGE_VISIBILITIES)[number];

export const supportMessages = pgTable(
  "support_messages",
  {
    id: uuid("id").primaryKey(),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => supportTickets.id, { onDelete: "no action", onUpdate: "no action" }),
    clientMessageId: text("client_message_id"),
    authorType: text("author_type").$type<SupportMessageAuthorType>().notNull(),
    authorId: uuid("author_id"),
    visibility: text("visibility").$type<SupportMessageVisibility>().notNull(),
    body: text("body").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    editedAt: timestamp("edited_at", { withTimezone: true }),
  },
  (table) => [
    check(
      "support_messages_author_type_check",
      sql`${table.authorType} IN ('TRADER','SUPPORT','SYSTEM')`,
    ),
    check(
      "support_messages_visibility_check",
      sql`${table.visibility} IN ('CUSTOMER_VISIBLE','INTERNAL_NOTE')`,
    ),
    check(
      "support_messages_internal_note_author_check",
      sql`${table.visibility} <> 'INTERNAL_NOTE' OR ${table.authorType} = 'SUPPORT'`,
    ),
    check("support_messages_body_check", sql`length(btrim(${table.body})) > 0`),
    index("support_messages_ticket_created_idx").on(table.ticketId, table.createdAt),
    uniqueIndex("support_messages_client_id_unique")
      .on(table.ticketId, table.authorType, table.clientMessageId)
      .where(sql`${table.clientMessageId} IS NOT NULL`),
  ],
);

export type SupportMessage = typeof supportMessages.$inferSelect;
export type NewSupportMessage = typeof supportMessages.$inferInsert;
