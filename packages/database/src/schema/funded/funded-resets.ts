import { sql } from "drizzle-orm";
import { bigint, check, index, numeric, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { fundedAccountInstances } from "./funded-account-instances.js";
import { fundedAccounts } from "./funded-accounts.js";

export const fundedResets = pgTable(
  "funded_resets",
  {
    id: uuid("id").primaryKey(),
    fundedAccountId: uuid("funded_account_id")
      .notNull()
      .references(() => fundedAccounts.id, { onDelete: "no action", onUpdate: "no action" }),
    previousInstanceId: uuid("previous_instance_id")
      .notNull()
      .references(() => fundedAccountInstances.id, {
        onDelete: "no action",
        onUpdate: "no action",
      }),
    newInstanceId: uuid("new_instance_id").references(() => fundedAccountInstances.id, {
      onDelete: "no action",
      onUpdate: "no action",
    }),
    resetPrice: numeric("reset_price", { precision: 24, scale: 8, mode: "string" }).notNull(),
    priceCurrency: text("price_currency").notNull(),
    status: text("status").notNull(),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    appliedAt: timestamp("applied_at", { withTimezone: true }),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (table) => [
    index("funded_resets_account_created_idx").on(table.fundedAccountId, table.createdAt.desc()),
    check("funded_resets_reset_price_check", sql`${table.resetPrice} > 0`),
    check("funded_resets_price_currency_check", sql`${table.priceCurrency} = 'USD'`),
    check("funded_resets_version_check", sql`${table.version} >= 0`),
  ],
);

export type FundedReset = typeof fundedResets.$inferSelect;
export type NewFundedReset = typeof fundedResets.$inferInsert;
