import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "../identity/users.js";
import { challenges } from "../challenges/challenges.js";
import { fundedAccounts } from "../funded/funded-accounts.js";
import { challengeCheckouts } from "../commerce/challenge-checkouts.js";
import { affiliateCodes } from "../commerce/affiliate-codes.js";
import { affiliateProfiles } from "../commerce/affiliate-profiles.js";
import { affiliateAttributionPeriods } from "../commerce/affiliate-attribution-periods.js";
import { affiliateCategoryPolicyVersions } from "../commerce/affiliate-category-policy-versions.js";
import { affiliateCommissionOverrides } from "../commerce/affiliate-commission-overrides.js";
import { affiliateDiscountVersions } from "../commerce/affiliate-discount-versions.js";
import { adminAuditEvents } from "../operations/admin-audit-events.js";
import { subscriptionPriceVersions } from "./subscription-price-versions.js";

const money = (name: string) => numeric(name, { precision: 24, scale: 8, mode: "string" });
const instant = (name: string) => timestamp(name, { withTimezone: true });
export const weeklySubscriptions = pgTable(
  "weekly_subscriptions",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    initialCheckoutId: uuid("initial_checkout_id")
      .unique()
      .references(() => challengeCheckouts.id),
    evaluationChallengeId: uuid("evaluation_challenge_id")
      .unique()
      .references(() => challenges.id),
    fundedAccountId: uuid("funded_account_id")
      .unique()
      .references(() => fundedAccounts.id),
    accountSize: money("account_size").notNull(),
    weeklyFee: money("weekly_fee").notNull(),
    unlockFee: money("unlock_fee"),
    renewalAnchor: instant("renewal_anchor"),
    paidThrough: instant("paid_through"),
    /** Migration 0063: NULL scope = legacy Monday-calendar row; set = rolling row. */
    scope: text("scope").$type<"EVALUATION" | "FUNDED">(),
    plan: text("plan").$type<"ONE_STEP" | "TWO_STEP">(),
    activatedAt: instant("activated_at"),
    priceVersionId: uuid("price_version_id").references(() => subscriptionPriceVersions.id),
    billingState: text("billing_state").notNull(),
    createdAt: instant("created_at").notNull(),
    updatedAt: instant("updated_at").notNull(),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (t) => [
    index("weekly_subscriptions_user_idx").on(t.userId),
    check(
      "weekly_subscriptions_state_check",
      sql`${t.billingState} IN ('PENDING', 'PAID', 'EVALUATION_EXPIRED', 'FUNDED_LOCKED', 'PAYMENT_REVIEW')`,
    ),
    check(
      "weekly_subscriptions_prices_check",
      sql`${t.accountSize} > 0 AND ${t.weeklyFee} > 0 AND ${t.weeklyFee} <> 'NaN'::numeric AND (${t.unlockFee} IS NULL OR ${t.unlockFee} = ${t.weeklyFee} * 3) AND (${t.scope} IS NOT NULL OR ${t.unlockFee} IS NOT NULL)`,
    ),
    check(
      "weekly_subscriptions_calendar_check",
      sql`${t.scope} IS NOT NULL OR (${t.renewalAnchor} IS NOT NULL AND extract(isodow FROM ${t.renewalAnchor} AT TIME ZONE 'UTC') = 1 AND (${t.renewalAnchor} AT TIME ZONE 'UTC')::time = time '00:00' AND (${t.paidThrough} IS NULL OR (${t.paidThrough} >= ${t.renewalAnchor} AND extract(isodow FROM ${t.paidThrough} AT TIME ZONE 'UTC') = 1 AND (${t.paidThrough} AT TIME ZONE 'UTC')::time = time '00:00')))`,
    ),
    check(
      "weekly_subscriptions_rolling_check",
      sql`${t.scope} IS NULL OR (${t.scope} IN ('EVALUATION', 'FUNDED') AND ${t.plan} IS NOT NULL AND ${t.plan} IN ('ONE_STEP', 'TWO_STEP') AND ((${t.scope} = 'EVALUATION' AND ${t.fundedAccountId} IS NULL AND ${t.initialCheckoutId} IS NOT NULL) OR (${t.scope} = 'FUNDED' AND ${t.evaluationChallengeId} IS NULL)) AND (${t.activatedAt} IS NULL) = (${t.paidThrough} IS NULL) AND (${t.activatedAt} IS NULL OR ${t.paidThrough} > ${t.activatedAt}))`,
    ),
    check(
      "weekly_subscriptions_legacy_columns_check",
      sql`${t.scope} IS NOT NULL OR (${t.plan} IS NULL AND ${t.activatedAt} IS NULL AND ${t.priceVersionId} IS NULL AND ${t.initialCheckoutId} IS NOT NULL)`,
    ),
    index("weekly_subscriptions_paid_through_idx")
      .on(t.paidThrough, t.id)
      .where(sql`${t.paidThrough} IS NOT NULL`),
    check("weekly_subscriptions_version_check", sql`${t.version} >= 0`),
  ],
);
export const billingObligations = pgTable(
  "billing_obligations",
  {
    id: uuid("id").primaryKey(),
    subscriptionId: uuid("subscription_id")
      .notNull()
      .references(() => weeklySubscriptions.id),
    purpose: text("purpose").notNull(),
    periodStart: instant("period_start"),
    periodEnd: instant("period_end"),
    deadline: instant("deadline"),
    amount: money("amount").notNull(),
    baseAmount: money("base_amount"),
    discountAmount: money("discount_amount").default("0").notNull(),
    commissionBasis: money("commission_basis").notNull(),
    affiliateCodeId: uuid("affiliate_code_id").references(() => affiliateCodes.id),
    state: text("state").notNull(),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    invoiceIssuedAt: instant("invoice_issued_at"),
    invoiceValidUntil: instant("invoice_valid_until"),
    settlementIdentifier: text("settlement_identifier").unique(),
    settledAt: instant("settled_at"),
    waivedFrom: instant("waived_from"),
    /** Migration 0063: NULL purchased_weeks = legacy Monday-calendar obligation; set = immutable rolling quote. */
    purchasedWeeks: integer("purchased_weeks"),
    durationSeconds: bigint("duration_seconds", { mode: "bigint" }),
    unitPrice: money("unit_price"),
    priceVersionId: uuid("price_version_id").references(() => subscriptionPriceVersions.id),
    discountSource: text("discount_source").$type<
      "NONE" | "COUPON" | "AFFILIATE_GLOBAL" | "AFFILIATE_CODE"
    >(),
    affiliateDiscountVersionId: uuid("affiliate_discount_version_id").references(
      () => affiliateDiscountVersions.id,
    ),
    attributionPeriodId: uuid("attribution_period_id").references(
      () => affiliateAttributionPeriods.id,
    ),
    commissionCategory: text("commission_category").$type<
      "FIRST_PURCHASE" | "FIRST_PURCHASE_MULTIWEEK" | "ORDINARY_RENEWAL" | "REACTIVATION"
    >(),
    overrideState: text("override_state").$type<"NONE" | "APPLIED">(),
    overrideVersionId: uuid("override_version_id").references(
      () => affiliateCommissionOverrides.id,
    ),
    overrideRate: numeric("override_rate", { precision: 12, scale: 8, mode: "string" }),
    categoryPolicyVersionId: uuid("category_policy_version_id").references(
      () => affiliateCategoryPolicyVersions.id,
    ),
    requestFingerprint: text("request_fingerprint"),
    reviewReason: text("review_reason"),
    reviewReleaseAuditEventId: uuid("review_release_audit_event_id").references(
      () => adminAuditEvents.id,
    ),
    createdAt: instant("created_at").notNull(),
    updatedAt: instant("updated_at").notNull(),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (t) => [
    uniqueIndex("billing_obligations_period_purpose_unique").on(
      t.subscriptionId,
      t.periodStart,
      t.purpose,
    ),
    check(
      "billing_obligations_purpose_check",
      sql`${t.purpose} IN ('SUBSCRIPTION_PURCHASE', 'SUBSCRIPTION_RENEWAL', 'FUNDED_UNLOCK', 'FUNDED_ACTIVATION')`,
    ),
    check(
      "billing_obligations_state_check",
      sql`${t.state} IN ('DUE', 'SETTLED', 'WAIVED', 'REVIEW', 'PROMOTED')`,
    ),
    check(
      "billing_obligations_amount_check",
      sql`${t.amount} >= 0 AND ${t.discountAmount} >= 0 AND ${t.amount} <> 'NaN'::numeric AND ${t.discountAmount} <> 'NaN'::numeric AND ${t.amount} + ${t.discountAmount} = COALESCE(${t.baseAmount}, ${t.amount}) AND ((${t.purchasedWeeks} IS NULL AND ${t.commissionBasis} > 0 AND ((${t.purpose} = 'FUNDED_UNLOCK' AND COALESCE(${t.baseAmount}, ${t.amount}) = ${t.commissionBasis} * 3) OR (${t.purpose} <> 'FUNDED_UNLOCK' AND COALESCE(${t.baseAmount}, ${t.amount}) = ${t.commissionBasis}))) OR (${t.purchasedWeeks} IS NOT NULL AND ${t.commissionBasis} = ${t.amount}))`,
    ),
    check(
      "billing_obligations_calendar_check",
      sql`${t.purchasedWeeks} IS NOT NULL OR (${t.periodStart} IS NOT NULL AND ${t.periodEnd} IS NOT NULL AND ${t.deadline} IS NOT NULL AND ${t.periodEnd} = ${t.periodStart} + interval '168 hours' AND ${t.deadline} = ${t.periodStart} AND extract(isodow FROM ${t.periodStart} AT TIME ZONE 'UTC') = 1 AND (${t.periodStart} AT TIME ZONE 'UTC')::time = time '00:00')`,
    ),
    check(
      "billing_obligations_rolling_check",
      sql`${t.purchasedWeeks} IS NULL OR (${t.purchasedWeeks} >= 1 AND ${t.durationSeconds} IS NOT NULL AND ${t.durationSeconds} = ${t.purchasedWeeks}::bigint * 604800 AND ${t.unitPrice} IS NOT NULL AND ${t.unitPrice} > 0 AND ${t.unitPrice} <> 'NaN'::numeric AND ${t.priceVersionId} IS NOT NULL AND COALESCE(${t.baseAmount}, ${t.amount}) = ${t.unitPrice} * ${t.purchasedWeeks} AND ${t.purpose} IN ('SUBSCRIPTION_PURCHASE', 'SUBSCRIPTION_RENEWAL', 'FUNDED_ACTIVATION') AND ${t.periodStart} IS NULL AND ${t.periodEnd} IS NULL AND ${t.deadline} IS NULL AND ${t.waivedFrom} IS NULL AND ${t.commissionCategory} IS NOT NULL AND ${t.commissionCategory} IN ('FIRST_PURCHASE', 'FIRST_PURCHASE_MULTIWEEK', 'ORDINARY_RENEWAL', 'REACTIVATION') AND ${t.overrideState} IS NOT NULL AND ${t.overrideState} IN ('NONE', 'APPLIED') AND ((${t.overrideState} = 'APPLIED') = (${t.overrideVersionId} IS NOT NULL AND ${t.overrideRate} IS NOT NULL)) AND (${t.overrideRate} IS NULL OR ${t.overrideRate} BETWEEN 0 AND 100) AND ${t.discountSource} IS NOT NULL AND ${t.discountSource} IN ('NONE', 'COUPON', 'AFFILIATE_GLOBAL', 'AFFILIATE_CODE') AND ((${t.discountSource} IN ('AFFILIATE_GLOBAL', 'AFFILIATE_CODE')) = (${t.affiliateDiscountVersionId} IS NOT NULL)) AND ((${t.discountSource} = 'NONE') = (${t.discountAmount} = 0)) AND (${t.affiliateCodeId} IS NULL) = (${t.attributionPeriodId} IS NULL) AND ${t.requestFingerprint} IS NOT NULL AND ${t.requestFingerprint} ~ '^[0-9a-f]{64}$')`,
    ),
    check(
      "billing_obligations_legacy_columns_check",
      sql`${t.purchasedWeeks} IS NOT NULL OR (${t.durationSeconds} IS NULL AND ${t.unitPrice} IS NULL AND ${t.priceVersionId} IS NULL AND ${t.discountSource} IS NULL AND ${t.affiliateDiscountVersionId} IS NULL AND ${t.attributionPeriodId} IS NULL AND ${t.commissionCategory} IS NULL AND ${t.overrideState} IS NULL AND ${t.overrideVersionId} IS NULL AND ${t.overrideRate} IS NULL AND ${t.categoryPolicyVersionId} IS NULL AND ${t.requestFingerprint} IS NULL AND ${t.reviewReason} IS NULL AND ${t.reviewReleaseAuditEventId} IS NULL)`,
    ),
    check(
      "billing_obligations_funded_activation_rolling_check",
      sql`${t.purpose} <> 'FUNDED_ACTIVATION' OR ${t.purchasedWeeks} IS NOT NULL`,
    ),
    check(
      "billing_obligations_settlement_check",
      sql`(${t.state} = 'SETTLED') = (${t.settledAt} IS NOT NULL AND ${t.settlementIdentifier} IS NOT NULL)`,
    ),
    check("billing_obligations_version_check", sql`${t.version} >= 0`),
  ],
);
export const affiliateCustomerLinks = pgTable(
  "affiliate_customer_links",
  {
    userId: uuid("user_id")
      .primaryKey()
      .references(() => users.id),
    affiliateId: uuid("affiliate_id").references(() => affiliateProfiles.id),
    affiliateCodeId: uuid("affiliate_code_id").references(() => affiliateCodes.id),
    qualifyingPurchaseCount: bigint("qualifying_purchase_count", { mode: "bigint" }).notNull(),
    updatedAt: instant("updated_at").notNull(),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (t) => [
    check(
      "affiliate_customer_links_count_check",
      sql`${t.qualifyingPurchaseCount} >= 0 AND ${t.version} >= 0`,
    ),
    check(
      "affiliate_customer_links_relation_check",
      sql`(${t.affiliateId} IS NULL) = (${t.affiliateCodeId} IS NULL)`,
    ),
  ],
);
