import { sql } from "drizzle-orm";
import { index, jsonb, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { payments } from "./payments.js";

export const paymentEvents = pgTable(
  "payment_events",
  {
    id: uuid("id").primaryKey(),
    paymentId: uuid("payment_id").references(() => payments.id, {
      onDelete: "no action",
      onUpdate: "no action",
    }),
    provider: text("provider").notNull(),
    providerEventId: text("provider_event_id").notNull(),
    normalizedStatus: text("normalized_status").notNull(),
    payloadHash: text("payload_hash").notNull(),
    safeMetadata: jsonb("safe_metadata")
      .default(sql`'{}'::jsonb`)
      .notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
  },
  (table) => [
    unique("payment_events_provider_event_unique").on(table.provider, table.providerEventId),
    index("payment_events_payment_idx").on(table.paymentId),
  ],
);

export type PaymentEvent = typeof paymentEvents.$inferSelect;
export type NewPaymentEvent = typeof paymentEvents.$inferInsert;
