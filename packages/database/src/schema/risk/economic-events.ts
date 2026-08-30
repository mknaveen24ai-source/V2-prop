import { index, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";

export const economicEvents = pgTable(
  "economic_events",
  {
    id: uuid("id").primaryKey(),
    provider: text("provider").notNull(),
    providerEventId: text("provider_event_id").notNull(),
    title: text("title").notNull(),
    currency: text("currency").notNull(),
    impact: text("impact").notNull(),
    scheduledAt: timestamp("scheduled_at", { withTimezone: true }).notNull(),
    status: text("status").notNull(),
    sourcePayloadHash: text("source_payload_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    unique("economic_events_provider_event_unique").on(table.provider, table.providerEventId),
    index("economic_events_currency_scheduled_idx").on(table.currency, table.scheduledAt),
    index("economic_events_impact_scheduled_idx").on(table.impact, table.scheduledAt),
    index("economic_events_status_scheduled_idx").on(table.status, table.scheduledAt),
  ],
);

export type EconomicEvent = typeof economicEvents.$inferSelect;
export type NewEconomicEvent = typeof economicEvents.$inferInsert;
