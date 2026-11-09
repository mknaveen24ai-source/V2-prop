import { sql } from "drizzle-orm";
import { check, index, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { payments } from "./payments.js";

export const paymentReconciliationAttempts = pgTable(
  "payment_reconciliation_attempts",
  {
    id: uuid("id").primaryKey(),
    paymentId: uuid("payment_id")
      .notNull()
      .references(() => payments.id, { onDelete: "no action", onUpdate: "no action" }),
    provider: text("provider").notNull(),
    trigger: text("trigger").notNull(),
    outcome: text("outcome").notNull(),
    providerStatus: text("provider_status"),
    errorCode: text("error_code"),
    safeMetadata: jsonb("safe_metadata")
      .default(sql`'{}'::jsonb`)
      .notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("payment_reconciliation_attempts_payment_idx").on(
      table.paymentId,
      table.startedAt.desc(),
    ),
    index("payment_reconciliation_attempts_outcome_idx").on(table.outcome, table.startedAt),
    check(
      "payment_reconciliation_attempts_provider_check",
      sql`${table.provider} IN ('PLISIO', 'NOWPAYMENTS', 'MOCK')`,
    ),
    check(
      "payment_reconciliation_attempts_trigger_check",
      sql`${table.trigger} IN ('CREATE_RECOVERY', 'CALLBACK', 'SCHEDULED', 'ADMIN', 'INBOX')`,
    ),
    check(
      "payment_reconciliation_attempts_outcome_check",
      sql`${table.outcome} IN ('SUCCEEDED', 'FAILED', 'SKIPPED')`,
    ),
  ],
);

export type PaymentReconciliationAttempt = typeof paymentReconciliationAttempts.$inferSelect;
export type NewPaymentReconciliationAttempt = typeof paymentReconciliationAttempts.$inferInsert;
