import { pgTable, text, timestamp, unique, uuid, boolean } from "drizzle-orm/pg-core";

export const supportTeams = pgTable(
  "support_teams",
  {
    id: uuid("id").primaryKey(),
    name: text("name").notNull(),
    active: boolean("active").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [unique("support_teams_name_unique").on(table.name)],
);

export type SupportTeam = typeof supportTeams.$inferSelect;
export type NewSupportTeam = typeof supportTeams.$inferInsert;
