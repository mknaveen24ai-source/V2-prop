import { sql } from "drizzle-orm";
import { check, index, numeric, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { adminIdentities } from "../identity/admin-identities.js";
import { tradingAccounts } from "../trading/trading-accounts.js";
import { ledgerTransactions } from "./ledger-transactions.js";
import type { LedgerDirection } from "./ledger-entries.js";

export const balanceAdjustments = pgTable(
  "balance_adjustments",
  {
    id: uuid("id").primaryKey(),
    tradingAccountId: uuid("trading_account_id")
      .notNull()
      .references(() => tradingAccounts.id, { onDelete: "no action", onUpdate: "no action" }),
    ledgerTransactionId: uuid("ledger_transaction_id")
      .notNull()
      .unique()
      .references(() => ledgerTransactions.id, {
        onDelete: "no action",
        onUpdate: "no action",
      }),
    direction: text("direction").$type<LedgerDirection>().notNull(),
    amount: numeric("amount", { precision: 24, scale: 8, mode: "string" }).notNull(),
    beforeBalance: numeric("before_balance", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
    afterBalance: numeric("after_balance", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
    reason: text("reason").notNull(),
    adminId: uuid("admin_id")
      .notNull()
      .references(() => adminIdentities.id, { onDelete: "no action", onUpdate: "no action" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("balance_adjustments_account_created_idx").on(
      table.tradingAccountId,
      table.createdAt.desc(),
    ),
    check("balance_adjustments_direction_check", sql`${table.direction} IN ('DEBIT', 'CREDIT')`),
    check("balance_adjustments_amount_check", sql`${table.amount} > 0`),
  ],
);

export type BalanceAdjustment = typeof balanceAdjustments.$inferSelect;
export type NewBalanceAdjustment = typeof balanceAdjustments.$inferInsert;
