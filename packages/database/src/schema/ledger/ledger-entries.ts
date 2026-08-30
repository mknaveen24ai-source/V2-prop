import { sql } from "drizzle-orm";
import { check, index, jsonb, numeric, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { users } from "../identity/users.js";
import { ledgerTransactions } from "./ledger-transactions.js";

export const LEDGER_DIRECTIONS = ["DEBIT", "CREDIT"] as const;

export type LedgerDirection = (typeof LEDGER_DIRECTIONS)[number];

export const ledgerEntries = pgTable(
  "ledger_entries",
  {
    id: uuid("id").primaryKey(),
    ledgerTransactionId: uuid("ledger_transaction_id")
      .notNull()
      .references(() => ledgerTransactions.id, {
        onDelete: "no action",
        onUpdate: "no action",
      }),
    ledgerScope: text("ledger_scope").notNull(),
    accountId: uuid("account_id"),
    userId: uuid("user_id").references(() => users.id, {
      onDelete: "no action",
      onUpdate: "no action",
    }),
    entryType: text("entry_type").notNull(),
    direction: text("direction").$type<LedgerDirection>().notNull(),
    amount: numeric("amount", { precision: 24, scale: 8, mode: "string" }).notNull(),
    currency: text("currency").notNull(),
    metadata: jsonb("metadata")
      .default(sql`'{}'::jsonb`)
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("ledger_entries_transaction_idx").on(table.ledgerTransactionId),
    index("ledger_entries_scope_account_created_idx").on(
      table.ledgerScope,
      table.accountId,
      table.createdAt,
    ),
    index("ledger_entries_user_created_idx").on(table.userId, table.createdAt),
    check("ledger_entries_direction_check", sql`${table.direction} IN ('DEBIT', 'CREDIT')`),
    check("ledger_entries_amount_check", sql`${table.amount} > 0`),
  ],
);

export type LedgerEntry = typeof ledgerEntries.$inferSelect;
export type NewLedgerEntry = typeof ledgerEntries.$inferInsert;
