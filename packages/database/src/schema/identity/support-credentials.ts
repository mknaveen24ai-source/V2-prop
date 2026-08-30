import { pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { supportAgents } from "./support-agents.js";

export const supportCredentials = pgTable("support_credentials", {
  supportAgentId: uuid("support_agent_id")
    .primaryKey()
    .references(() => supportAgents.id, {
      onDelete: "no action",
      onUpdate: "no action",
    }),
  passwordHash: text("password_hash").notNull(),
  passwordChangedAt: timestamp("password_changed_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
});

export type SupportCredential = typeof supportCredentials.$inferSelect;
export type NewSupportCredential = typeof supportCredentials.$inferInsert;
