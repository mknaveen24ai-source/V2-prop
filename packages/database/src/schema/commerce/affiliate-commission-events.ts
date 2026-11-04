import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  integer,
  numeric,
  pgTable,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { billingObligations } from "../billing/subscriptions.js";
import { ledgerTransactions } from "../ledger/ledger-transactions.js";
import { affiliateAttributionPeriods } from "./affiliate-attribution-periods.js";
import { affiliateCategoryPolicyVersions } from "./affiliate-category-policy-versions.js";
import { affiliateCodes } from "./affiliate-codes.js";
import { affiliateCommissionOverrides } from "./affiliate-commission-overrides.js";
import { affiliateProfiles } from "./affiliate-profiles.js";
import { payments } from "./payments.js";

export const AFFILIATE_COMMISSION_CATEGORIES = [
  "FIRST_PURCHASE",
  "ORDINARY_RENEWAL",
  "REACTIVATION",
] as const;
export type AffiliateCommissionCategory = (typeof AFFILIATE_COMMISSION_CATEGORIES)[number];

const money = (name: string) => numeric(name, { precision: 24, scale: 8, mode: "string" });
const rate = (name: string) => numeric(name, { precision: 12, scale: 8, mode: "string" });

/** Migration 0063: immutable commission recognition event (one per payment allocation). The apply trigger advances the progress row. */
export const affiliateCommissionEvents = pgTable(
  "affiliate_commission_events",
  {
    id: uuid("id").primaryKey(),
    paymentId: uuid("payment_id")
      .notNull()
      .references(() => payments.id),
    obligationId: uuid("obligation_id")
      .notNull()
      .references(() => billingObligations.id),
    allocationKey: text("allocation_key").notNull(),
    eventKind: text("event_kind").notNull(),
    affiliateId: uuid("affiliate_id")
      .notNull()
      .references(() => affiliateProfiles.id),
    affiliateCodeId: uuid("affiliate_code_id")
      .notNull()
      .references(() => affiliateCodes.id),
    attributionPeriodId: uuid("attribution_period_id")
      .notNull()
      .references(() => affiliateAttributionPeriods.id),
    category: text("category").$type<AffiliateCommissionCategory>().notNull(),
    allocatedWeeks: integer("allocated_weeks").notNull(),
    countedWeeks: integer("counted_weeks").notNull(),
    countBefore: bigint("count_before", { mode: "bigint" }).notNull(),
    countAfter: bigint("count_after", { mode: "bigint" }).notNull(),
    tierBefore: smallint("tier_before").notNull(),
    tierAfter: smallint("tier_after").notNull(),
    defaultRate: rate("default_rate").notNull(),
    overrideRate: rate("override_rate"),
    effectiveRate: rate("effective_rate").notNull(),
    basis: money("basis").notNull(),
    commissionAmount: money("commission_amount").notNull(),
    policyVersion: integer("policy_version").notNull(),
    overrideVersionId: uuid("override_version_id").references(
      () => affiliateCommissionOverrides.id,
    ),
    categoryPolicyVersionId: uuid("category_policy_version_id").references(
      () => affiliateCategoryPolicyVersions.id,
    ),
    ledgerTransactionId: uuid("ledger_transaction_id").references(() => ledgerTransactions.id),
    recognizedAt: timestamp("recognized_at", { withTimezone: true }).notNull(),
    availableAt: timestamp("available_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    unique("affiliate_commission_events_unique").on(t.paymentId, t.allocationKey, t.eventKind),
    index("affiliate_commission_events_affiliate_idx").on(t.affiliateId, t.recognizedAt),
    check(
      "affiliate_commission_events_shape_check",
      sql`${t.eventKind} = 'RECOGNITION' AND length(${t.allocationKey}) BETWEEN 1 AND 80 AND ${t.policyVersion} = 1 AND ${t.category} IN ('FIRST_PURCHASE', 'ORDINARY_RENEWAL', 'REACTIVATION') AND ${t.allocatedWeeks} >= 1 AND ${t.countedWeeks} BETWEEN 0 AND ${t.allocatedWeeks} AND ${t.availableAt} = ${t.recognizedAt} AND (${t.overrideRate} IS NULL) = (${t.overrideVersionId} IS NULL) AND ((${t.commissionAmount} > 0) = (${t.ledgerTransactionId} IS NOT NULL))`,
    ),
    check(
      "affiliate_commission_events_count_check",
      sql`${t.countBefore} >= 0 AND ${t.countAfter} = ${t.countBefore} + ${t.countedWeeks} AND ${t.tierBefore} = public.affiliate_lifetime_tier(${t.countBefore}) AND ${t.tierAfter} = public.affiliate_lifetime_tier(${t.countAfter}) AND ${t.defaultRate} = public.affiliate_default_rate(${t.tierBefore})`,
    ),
    check(
      "affiliate_commission_events_rate_check",
      sql`(${t.category} = 'FIRST_PURCHASE' AND ${t.effectiveRate} = 40 AND ${t.overrideRate} IS NULL AND ${t.countedWeeks} = 0) OR (${t.category} = 'REACTIVATION' AND ${t.effectiveRate} = 10 AND ${t.overrideRate} IS NULL AND (${t.countedWeeks} = 0 OR ${t.countedWeeks} = ${t.allocatedWeeks})) OR (${t.category} = 'ORDINARY_RENEWAL' AND ${t.effectiveRate} = COALESCE(${t.overrideRate}, ${t.defaultRate}) AND ${t.countedWeeks} = ${t.allocatedWeeks})`,
    ),
    check(
      "affiliate_commission_events_amount_check",
      sql`${t.effectiveRate} BETWEEN 0 AND 100 AND ${t.basis} >= 0 AND ${t.basis} <> 'NaN'::numeric AND ${t.commissionAmount} = round(${t.basis} * ${t.effectiveRate} / 100, 8)`,
    ),
  ],
);

export type AffiliateCommissionEvent = typeof affiliateCommissionEvents.$inferSelect;
export type NewAffiliateCommissionEvent = typeof affiliateCommissionEvents.$inferInsert;
