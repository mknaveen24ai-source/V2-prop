import { sql } from "drizzle-orm";
import { check, index, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

export const LEDGER_TRANSACTION_STATUSES = ["PENDING", "POSTED", "REVERSED", "FAILED"] as const;

export type LedgerTransactionStatus = (typeof LEDGER_TRANSACTION_STATUSES)[number];

export const ledgerTransactions = pgTable(
  "ledger_transactions",
  {
    id: uuid("id").primaryKey(),
    transactionType: text("transaction_type").notNull(),
    sourceType: text("source_type").notNull(),
    sourceId: uuid("source_id").notNull(),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    status: text("status").$type<LedgerTransactionStatus>().notNull(),
    description: text("description"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    postedAt: timestamp("posted_at", { withTimezone: true }),
    metadata: jsonb("metadata")
      .default(sql`'{}'::jsonb`)
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("ledger_transactions_source_idx").on(table.sourceType, table.sourceId),
    index("ledger_transactions_status_created_idx").on(table.status, table.createdAt),
    check(
      "ledger_transactions_status_check",
      sql`${table.status} IN ('PENDING', 'POSTED', 'REVERSED', 'FAILED')`,
    ),
  ],
);

export type LedgerTransaction = typeof ledgerTransactions.$inferSelect;
export type NewLedgerTransaction = typeof ledgerTransactions.$inferInsert;
