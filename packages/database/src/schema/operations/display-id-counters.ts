import { bigint, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const displayIdCounters = pgTable("display_id_counters", {
  namespace: text("namespace").primaryKey(),
  nextValue: bigint("next_value", { mode: "bigint" }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
});

export type DisplayIdCounter = typeof displayIdCounters.$inferSelect;
export type NewDisplayIdCounter = typeof displayIdCounters.$inferInsert;
