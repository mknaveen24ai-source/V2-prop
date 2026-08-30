import { sql } from "drizzle-orm";
import { check, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { users } from "../identity/users.js";
import { fundedAccounts } from "./funded-accounts.js";
import type { FundedMode } from "./funded-accounts.js";

export const fundedModeSelections = pgTable(
  "funded_mode_selections",
  {
    fundedAccountId: uuid("funded_account_id")
      .primaryKey()
      .references(() => fundedAccounts.id, { onDelete: "no action", onUpdate: "no action" }),
    mode: text("mode").$type<FundedMode>().notNull(),
    selectedByUserId: uuid("selected_by_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "no action", onUpdate: "no action" }),
    selectedAt: timestamp("selected_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    check("funded_mode_selections_mode_check", sql`${table.mode} IN ('NON_SCALING', 'SCALING')`),
  ],
);

export type FundedModeSelection = typeof fundedModeSelections.$inferSelect;
export type NewFundedModeSelection = typeof fundedModeSelections.$inferInsert;
