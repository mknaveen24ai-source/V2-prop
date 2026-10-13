import { pgTable, text, timestamp, jsonb } from "drizzle-orm/pg-core";
export const workerHeartbeats = pgTable("worker_heartbeats", {
  name: text("name").primaryKey(),
  status: text("status").notNull(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull(),
  lastCompletedAt: timestamp("last_completed_at", { withTimezone: true }),
  details: jsonb("details").notNull(),
});
