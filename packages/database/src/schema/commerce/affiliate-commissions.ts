import { sql } from "drizzle-orm";
import { bigint, check, numeric, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { challenges } from "../challenges/challenges.js";
import { affiliateAttributions } from "./affiliate-attributions.js";
import { affiliateProfiles } from "./affiliate-profiles.js";
import { challengeOrders } from "./challenge-orders.js";
import { payments } from "./payments.js";

export const affiliateCommissions = pgTable(
  "affiliate_commissions",
  {
    id: uuid("id").primaryKey(),
    affiliateId: uuid("affiliate_id")
      .notNull()
      .references(() => affiliateProfiles.id, { onDelete: "no action", onUpdate: "no action" }),
    challengeOrderId: uuid("challenge_order_id")
      .notNull()
      .references(() => challengeOrders.id, { onDelete: "no action", onUpdate: "no action" }),
    attributionId: uuid("attribution_id")
      .notNull()
      .unique()
      .references(() => affiliateAttributions.id, { onDelete: "no action", onUpdate: "no action" }),
    sourcePaymentId: uuid("source_payment_id")
      .notNull()
      .references(() => payments.id, { onDelete: "no action", onUpdate: "no action" }),
    sourceChallengeId: uuid("source_challenge_id")
      .notNull()
      .references(() => challenges.id, { onDelete: "no action", onUpdate: "no action" }),
    qualifyingPurchaseCountSnapshot: bigint("qualifying_purchase_count_snapshot", {
      mode: "bigint",
    }).notNull(),
    tierRate: numeric("tier_rate", { precision: 12, scale: 8, mode: "string" }).notNull(),
    overrideRateSnapshot: numeric("override_rate_snapshot", {
      precision: 12,
      scale: 8,
      mode: "string",
    }),
    appliedRate: numeric("applied_rate", { precision: 12, scale: 8, mode: "string" }).notNull(),
    commissionBasis: numeric("commission_basis", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
    commissionAmount: numeric("commission_amount", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
    currency: text("currency").notNull(),
    recognizedAt: timestamp("recognized_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    check(
      "affiliate_commissions_qualifying_purchase_count_check",
      sql`${table.qualifyingPurchaseCountSnapshot} >= 1`,
    ),
    check("affiliate_commissions_tier_rate_check", sql`${table.tierRate} >= 0`),
    check(
      "affiliate_commissions_override_rate_check",
      sql`${table.overrideRateSnapshot} IS NULL OR ${table.overrideRateSnapshot} >= 0`,
    ),
    check("affiliate_commissions_applied_rate_check", sql`${table.appliedRate} >= 0`),
    check("affiliate_commissions_basis_check", sql`${table.commissionBasis} >= 0`),
    check("affiliate_commissions_amount_check", sql`${table.commissionAmount} >= 0`),
    check("affiliate_commissions_currency_check", sql`${table.currency} = 'USD'`),
  ],
);

export type AffiliateCommission = typeof affiliateCommissions.$inferSelect;
export type NewAffiliateCommission = typeof affiliateCommissions.$inferInsert;
