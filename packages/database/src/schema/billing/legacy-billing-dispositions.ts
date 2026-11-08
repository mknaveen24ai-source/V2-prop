import { sql } from "drizzle-orm";
import { check, index, jsonb, numeric, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { billingObligations, weeklySubscriptions } from "./subscriptions.js";

export const LEGACY_BILLING_DISPOSITIONS = [
  "NOT_ISSUED_RETIRED",
  "ISSUED_UNPAID_RETAIN_IF_PAID",
  "SETTLED_NO_ACTION",
  "WAIVED_NO_ACTION",
  "REVIEW_RETAINED",
] as const;
export type LegacyBillingDisposition = (typeof LEGACY_BILLING_DISPOSITIONS)[number];

/** Migration 0066: insert-only reviewed binding of a legacy (purchased_weeks IS NULL) obligation at cutover.
 * The payment row (MANUAL_REVIEW) and obligation state carry a late payment; this row records what was bound. */
export const legacyBillingDispositions = pgTable(
  "legacy_billing_dispositions",
  {
    obligationId: uuid("obligation_id")
      .primaryKey()
      .references(() => billingObligations.id, { onDelete: "no action", onUpdate: "no action" }),
    subscriptionId: uuid("subscription_id")
      .notNull()
      .references(() => weeklySubscriptions.id, { onDelete: "no action", onUpdate: "no action" }),
    disposition: text("disposition").$type<LegacyBillingDisposition>().notNull(),
    boundAmount: numeric("bound_amount", { precision: 24, scale: 8, mode: "string" }),
    invoiceId: text("invoice_id"),
    evidence: jsonb("evidence").notNull(),
    evidenceSha256: text("evidence_sha256").notNull(),
    recordedAt: timestamp("recorded_at", { withTimezone: true })
      .default(sql`clock_timestamp()`)
      .notNull(),
  },
  (t) => [
    index("legacy_billing_dispositions_subscription_idx").on(t.subscriptionId),
    check(
      "legacy_billing_dispositions_disposition_check",
      sql`${t.disposition} IN ('NOT_ISSUED_RETIRED', 'ISSUED_UNPAID_RETAIN_IF_PAID', 'SETTLED_NO_ACTION', 'WAIVED_NO_ACTION', 'REVIEW_RETAINED')`,
    ),
    check(
      "legacy_billing_dispositions_amount_check",
      sql`${t.boundAmount} IS NULL OR (${t.boundAmount} >= 0 AND ${t.boundAmount} <> 'NaN'::numeric)`,
    ),
    check(
      "legacy_billing_dispositions_invoice_check",
      sql`${t.invoiceId} IS NULL OR length(${t.invoiceId}) BETWEEN 1 AND 200`,
    ),
    check(
      "legacy_billing_dispositions_retained_check",
      sql`${t.disposition} <> 'ISSUED_UNPAID_RETAIN_IF_PAID' OR (${t.boundAmount} IS NOT NULL AND ${t.invoiceId} IS NOT NULL)`,
    ),
    check(
      "legacy_billing_dispositions_evidence_check",
      sql`jsonb_typeof(${t.evidence}) = 'object' AND ${t.evidenceSha256} = encode(sha256(convert_to(${t.evidence}::text, 'UTF8')), 'hex')`,
    ),
  ],
);
export type LegacyBillingDispositionRow = typeof legacyBillingDispositions.$inferSelect;
export type NewLegacyBillingDispositionRow = typeof legacyBillingDispositions.$inferInsert;
