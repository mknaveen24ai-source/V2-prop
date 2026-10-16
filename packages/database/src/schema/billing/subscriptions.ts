import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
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
      .notNull()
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
    unlockFee: money("unlock_fee").notNull(),
    renewalAnchor: instant("renewal_anchor").notNull(),
    paidThrough: instant("paid_through"),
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
      sql`${t.accountSize} > 0 AND ${t.weeklyFee} > 0 AND ${t.unlockFee} = ${t.weeklyFee} * 3 AND ${t.weeklyFee} <> 'NaN'::numeric`,
    ),
    check(
      "weekly_subscriptions_calendar_check",
      sql`extract(isodow FROM ${t.renewalAnchor} AT TIME ZONE 'UTC') = 1 AND (${t.renewalAnchor} AT TIME ZONE 'UTC')::time = time '00:00' AND (${t.paidThrough} IS NULL OR (${t.paidThrough} >= ${t.renewalAnchor} AND extract(isodow FROM ${t.paidThrough} AT TIME ZONE 'UTC') = 1 AND (${t.paidThrough} AT TIME ZONE 'UTC')::time = time '00:00'))`,
    ),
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
    periodStart: instant("period_start").notNull(),
    periodEnd: instant("period_end").notNull(),
    deadline: instant("deadline").notNull(),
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
      sql`${t.purpose} IN ('SUBSCRIPTION_PURCHASE', 'SUBSCRIPTION_RENEWAL', 'FUNDED_UNLOCK')`,
    ),
    check(
      "billing_obligations_state_check",
      sql`${t.state} IN ('DUE', 'SETTLED', 'WAIVED', 'REVIEW', 'PROMOTED')`,
    ),
    check(
      "billing_obligations_amount_check",
      sql`${t.amount} >= 0 AND ${t.discountAmount} >= 0 AND ${t.commissionBasis} > 0 AND ${t.amount} <> 'NaN'::numeric AND ${t.discountAmount} <> 'NaN'::numeric AND ${t.amount}+${t.discountAmount}=COALESCE(${t.baseAmount},${t.amount}) AND (${t.purpose} = 'FUNDED_UNLOCK' AND COALESCE(${t.baseAmount},${t.amount}) = ${t.commissionBasis} * 3 OR ${t.purpose} <> 'FUNDED_UNLOCK' AND COALESCE(${t.baseAmount},${t.amount}) = ${t.commissionBasis})`,
    ),
    check(
      "billing_obligations_calendar_check",
      sql`${t.periodEnd} = ${t.periodStart} + interval '168 hours' AND ${t.deadline} = ${t.periodStart} AND extract(isodow FROM ${t.periodStart} AT TIME ZONE 'UTC') = 1 AND (${t.periodStart} AT TIME ZONE 'UTC')::time = time '00:00'`,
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
