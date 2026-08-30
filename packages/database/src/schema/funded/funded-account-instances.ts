import { sql } from "drizzle-orm";
import { check, integer, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { tradingAccounts } from "../trading/trading-accounts.js";
import { fundedAccounts } from "./funded-accounts.js";

export const fundedAccountInstances = pgTable(
  "funded_account_instances",
  {
    id: uuid("id").primaryKey(),
    fundedAccountId: uuid("funded_account_id")
      .notNull()
      .references(() => fundedAccounts.id, { onDelete: "no action", onUpdate: "no action" }),
    tradingAccountId: uuid("trading_account_id")
      .notNull()
      .unique()
      .references(() => tradingAccounts.id, { onDelete: "no action", onUpdate: "no action" }),
    instanceNumber: integer("instance_number").notNull(),
    status: text("status").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  (table) => [
    unique("funded_account_instances_funded_account_id_instance_number_unique").on(
      table.fundedAccountId,
      table.instanceNumber,
    ),
    check("funded_account_instances_instance_number_check", sql`${table.instanceNumber} >= 1`),
  ],
);

export type FundedAccountInstance = typeof fundedAccountInstances.$inferSelect;
export type NewFundedAccountInstance = typeof fundedAccountInstances.$inferInsert;
