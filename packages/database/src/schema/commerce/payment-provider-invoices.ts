import { sql } from "drizzle-orm";
import {
  check,
  index,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { payments } from "./payments.js";

export const paymentProviderInvoices = pgTable(
  "payment_provider_invoices",
  {
    id: uuid("id").primaryKey(),
    paymentId: uuid("payment_id")
      .notNull()
      .references(() => payments.id, { onDelete: "no action", onUpdate: "no action" }),
    provider: text("provider").notNull(),
    providerTransactionId: text("provider_transaction_id").notNull(),
    providerOrderId: text("provider_order_id").notNull(),
    parentTransactionId: text("parent_transaction_id"),
    relationship: text("relationship").notNull(),
    providerStatus: text("provider_status").notNull(),
    sourceAmount: numeric("source_amount", { precision: 24, scale: 8, mode: "string" }),
    sourceCurrency: text("source_currency"),
    cryptoAmount: numeric("crypto_amount", { precision: 38, scale: 18, mode: "string" }),
    cryptoCurrency: text("crypto_currency"),
    receivedAmount: numeric("received_amount", { precision: 38, scale: 18, mode: "string" }),
    switchId: text("switch_id"),
    safeMetadata: jsonb("safe_metadata")
      .default(sql`'{}'::jsonb`)
      .notNull(),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    unique("payment_provider_invoices_provider_transaction_unique").on(
      table.provider,
      table.providerTransactionId,
    ),
    index("payment_provider_invoices_payment_idx").on(table.paymentId, table.firstSeenAt),
    index("payment_provider_invoices_order_idx").on(table.provider, table.providerOrderId),
    check("payment_provider_invoices_provider_check", sql`${table.provider} = 'PLISIO'`),
    check(
      "payment_provider_invoices_relationship_check",
      sql`${table.relationship} IN ('ROOT', 'CHILD')`,
    ),
  ],
);

export type PaymentProviderInvoice = typeof paymentProviderInvoices.$inferSelect;
export type NewPaymentProviderInvoice = typeof paymentProviderInvoices.$inferInsert;
