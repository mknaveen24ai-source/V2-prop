import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { ledgerTransactions } from "../ledger/ledger-transactions.js";
import { payments } from "../commerce/payments.js";
import { affiliateProfiles } from "../commerce/affiliate-profiles.js";
import { affiliateCodes } from "../commerce/affiliate-codes.js";
import { couponGrants } from "../commerce/coupon-promotions.js";
import { billingObligations, weeklySubscriptions } from "./subscriptions.js";

export const billingPeriods = pgTable(
  "billing_periods",
  {
    id: uuid("id").primaryKey(),
    subscriptionId: uuid("subscription_id")
      .notNull()
      .references(() => weeklySubscriptions.id),
    obligationId: uuid("obligation_id")
      .notNull()
      .unique()
      .references(() => billingObligations.id),
    grantId: uuid("grant_id")
      .unique()
      .references(() => couponGrants.id),
    paymentId: uuid("payment_id")
      .unique()
      .references(() => payments.id),
    periodStart: timestamp("period_start", { withTimezone: true }).notNull(),
    periodEnd: timestamp("period_end", { withTimezone: true }).notNull(),
    /** Migration 0063: NULL kind = legacy 168 h Monday period; INITIAL / ADVANCE / LATE = rolling grant. */
    kind: text("kind").$type<"INITIAL" | "ADVANCE" | "LATE">(),
    purchasedWeeks: integer("purchased_weeks"),
    durationSeconds: bigint("duration_seconds", { mode: "bigint" }),
    activatedAt: timestamp("activated_at", { withTimezone: true }),
    previousPaidThrough: timestamp("previous_paid_through", { withTimezone: true }),
    ledgerTransactionId: uuid("ledger_transaction_id").references(() => ledgerTransactions.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    check(
      "billing_periods_consideration_check",
      sql`(${t.paymentId} IS NULL) <> (${t.grantId} IS NULL)`,
    ),
    uniqueIndex("billing_periods_subscription_week_unique").on(t.subscriptionId, t.periodStart),
    check(
      "billing_periods_calendar_check",
      sql`(${t.kind} IS NULL AND ${t.periodEnd} = ${t.periodStart} + interval '168 hours' AND ${t.purchasedWeeks} IS NULL AND ${t.durationSeconds} IS NULL AND ${t.activatedAt} IS NULL AND ${t.previousPaidThrough} IS NULL AND ${t.ledgerTransactionId} IS NULL) OR (${t.kind} IN ('INITIAL', 'ADVANCE', 'LATE') AND ${t.purchasedWeeks} IS NOT NULL AND ${t.purchasedWeeks} >= 1 AND ${t.durationSeconds} IS NOT NULL AND ${t.durationSeconds} = ${t.purchasedWeeks}::bigint * 604800 AND ${t.periodEnd} = ${t.periodStart} + (${t.durationSeconds} * interval '1 second') AND ${t.activatedAt} IS NOT NULL AND (${t.paymentId} IS NULL OR ${t.ledgerTransactionId} IS NOT NULL) AND ((${t.kind} = 'INITIAL' AND ${t.previousPaidThrough} IS NULL AND ${t.periodStart} = ${t.activatedAt}) OR (${t.kind} = 'ADVANCE' AND ${t.previousPaidThrough} IS NOT NULL AND ${t.previousPaidThrough} > ${t.activatedAt} AND ${t.periodStart} = ${t.previousPaidThrough}) OR (${t.kind} = 'LATE' AND ${t.previousPaidThrough} IS NOT NULL AND ${t.previousPaidThrough} <= ${t.activatedAt} AND ${t.periodStart} = ${t.activatedAt})))`,
    ),
  ],
);
export const weeklyAffiliateCommissions = pgTable(
  "weekly_affiliate_commissions",
  {
    id: uuid("id").primaryKey(),
    paymentId: uuid("payment_id")
      .notNull()
      .unique()
      .references(() => payments.id),
    obligationId: uuid("obligation_id")
      .notNull()
      .unique()
      .references(() => billingObligations.id),
    affiliateId: uuid("affiliate_id")
      .notNull()
      .references(() => affiliateProfiles.id),
    affiliateCodeId: uuid("affiliate_code_id")
      .notNull()
      .references(() => affiliateCodes.id),
    rate: numeric("rate", { precision: 12, scale: 8, mode: "string" }).notNull(),
    basis: numeric("basis", { precision: 24, scale: 8, mode: "string" }).notNull(),
    amount: numeric("amount", { precision: 24, scale: 8, mode: "string" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    check(
      "weekly_affiliate_commissions_amount_check",
      sql`${t.rate} IN (10,40) AND ${t.basis} > 0 AND ${t.amount} = round(${t.basis} * ${t.rate} / 100,8) AND ${t.basis} <> 'NaN'::numeric`,
    ),
  ],
);
