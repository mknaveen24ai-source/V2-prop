import { sql } from "drizzle-orm";
import { bigint, check, jsonb, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { tradingAccounts } from "./trading-accounts.js";

export const accountEvents = pgTable(
  "account_events",
  {
    id: uuid("id").primaryKey(),
    tradingAccountId: uuid("trading_account_id")
      .notNull()
      .references(() => tradingAccounts.id, { onDelete: "no action", onUpdate: "no action" }),
    sequence: bigint("sequence", { mode: "bigint" }).notNull(),
    eventType: text("event_type").notNull(),
    payload: jsonb("payload").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    unique("account_events_account_sequence_unique").on(table.tradingAccountId, table.sequence),
    check("account_events_sequence_check", sql`${table.sequence} >= 1`),
  ],
);

export type AccountEvent = typeof accountEvents.$inferSelect;
export type NewAccountEvent = typeof accountEvents.$inferInsert;
