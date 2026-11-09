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
    providerInvoiceId: text("provider_invoice_id"),
    network: text("network"),
    requiredCryptoAmountFirstSeen: numeric("required_crypto_amount_first_seen", {
      precision: 38,
      scale: 18,
      mode: "string",
    }),
    requiredCryptoAmountLatest: numeric("required_crypto_amount_latest", {
      precision: 38,
      scale: 18,
      mode: "string",
    }),
    outcomeAmount: numeric("outcome_amount", { precision: 38, scale: 18, mode: "string" }),
    outcomeCurrency: text("outcome_currency"),
    actuallyPaidFiat: numeric("actually_paid_fiat", { precision: 24, scale: 8, mode: "string" }),
    originType: text("origin_type"),
    providerCreatedAt: timestamp("provider_created_at", { withTimezone: true }),
    providerUpdatedAt: timestamp("provider_updated_at", { withTimezone: true }),
    providerExpiryEstimateAt: timestamp("provider_expiry_estimate_at", { withTimezone: true }),
    evidenceHash: text("evidence_hash"),
  },
  (table) => [
    unique("payment_provider_invoices_provider_transaction_unique").on(
      table.provider,
      table.providerTransactionId,
    ),
    index("payment_provider_invoices_payment_idx").on(table.paymentId, table.firstSeenAt),
    index("payment_provider_invoices_order_idx").on(table.provider, table.providerOrderId),
    index("payment_provider_invoices_provider_invoice_idx")
      .on(table.provider, table.providerInvoiceId)
      .where(sql`${table.providerInvoiceId} IS NOT NULL`),
    check(
      "payment_provider_invoices_provider_check",
      sql`${table.provider} IN ('PLISIO', 'NOWPAYMENTS', 'MOCK')`,
    ),
    check(
      "payment_provider_invoices_evidence_amounts_check",
      sql`(${table.requiredCryptoAmountFirstSeen} IS NULL OR ${table.requiredCryptoAmountFirstSeen} >= 0) AND (${table.requiredCryptoAmountLatest} IS NULL OR ${table.requiredCryptoAmountLatest} >= 0) AND (${table.outcomeAmount} IS NULL OR ${table.outcomeAmount} >= 0) AND (${table.actuallyPaidFiat} IS NULL OR ${table.actuallyPaidFiat} >= 0)`,
    ),
    check(
      "payment_provider_invoices_evidence_hash_check",
      sql`${table.evidenceHash} IS NULL OR ${table.evidenceHash} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "payment_provider_invoices_relationship_check",
      sql`${table.relationship} IN ('ROOT', 'CHILD')`,
    ),
  ],
);

export type PaymentProviderInvoice = typeof paymentProviderInvoices.$inferSelect;
export type NewPaymentProviderInvoice = typeof paymentProviderInvoices.$inferInsert;
