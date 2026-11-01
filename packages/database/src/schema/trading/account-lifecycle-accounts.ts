import { sql } from "drizzle-orm";
import { check, integer, pgTable, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { accountLifecycles } from "./account-lifecycles.js";
import { tradingAccounts } from "./trading-accounts.js";

/** Insert-only lifecycle to trading-account mapping; the current account has the highest ordinal. */
export const accountLifecycleAccounts = pgTable(
  "account_lifecycle_accounts",
  {
    tradingAccountId: uuid("trading_account_id")
      .primaryKey()
      .references(() => tradingAccounts.id, { onDelete: "no action", onUpdate: "no action" }),
    lifecycleId: uuid("lifecycle_id")
      .notNull()
      .references(() => accountLifecycles.id, { onDelete: "no action", onUpdate: "no action" }),
    ordinal: integer("ordinal").notNull(),
    mappedAt: timestamp("mapped_at", { withTimezone: true })
      .default(sql`clock_timestamp()`)
      .notNull(),
  },
  (t) => [
    unique("account_lifecycle_accounts_lifecycle_ordinal_unique").on(t.lifecycleId, t.ordinal),
    unique("account_lifecycle_accounts_account_lifecycle_unique").on(
      t.tradingAccountId,
      t.lifecycleId,
    ),
    check("account_lifecycle_accounts_ordinal_check", sql`${t.ordinal} >= 1`),
  ],
);
export type AccountLifecycleAccount = typeof accountLifecycleAccounts.$inferSelect;
export type NewAccountLifecycleAccount = typeof accountLifecycleAccounts.$inferInsert;
