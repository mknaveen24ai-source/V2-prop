import { sql } from "drizzle-orm";
import { bigint, check, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { supportTeams } from "../support/support-teams.js";

export const SUPPORT_AGENT_STATUSES = ["ACTIVE", "SUSPENDED", "DEACTIVATED"] as const;

export type SupportAgentStatus = (typeof SUPPORT_AGENT_STATUSES)[number];

export const supportAgents = pgTable(
  "support_agents",
  {
    id: uuid("id").primaryKey(),
    emailNormalized: text("email_normalized").notNull().unique(),
    emailOriginal: text("email_original").notNull(),
    displayName: text("display_name").notNull(),
    teamId: uuid("team_id").references(() => supportTeams.id, {
      onDelete: "no action",
      onUpdate: "no action",
    }),
    status: text("status").$type<SupportAgentStatus>().notNull(),
    tokenVersion: bigint("token_version", { mode: "bigint" })
      .default(sql`1`)
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (table) => [
    check(
      "support_agents_status_check",
      sql`${table.status} IN ('ACTIVE', 'SUSPENDED', 'DEACTIVATED')`,
    ),
  ],
);

export type SupportAgent = typeof supportAgents.$inferSelect;
export type NewSupportAgent = typeof supportAgents.$inferInsert;
