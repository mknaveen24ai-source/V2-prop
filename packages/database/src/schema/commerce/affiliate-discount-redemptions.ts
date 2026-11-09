import { sql } from "drizzle-orm";
import { check, numeric, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { billingObligations } from "../billing/subscriptions.js";
import { affiliateDiscountVersions } from "./affiliate-discount-versions.js";
import { payments } from "./payments.js";

export const AFFILIATE_DISCOUNT_REDEMPTION_STATES = ["RESERVED", "COMMITTED", "RELEASED"] as const;
export type AffiliateDiscountRedemptionState =
  (typeof AFFILIATE_DISCOUNT_REDEMPTION_STATES)[number];

/** Migration 0063: one redemption per discounted rolling obligation (evidence for the discount; D9 never combined with a coupon). */
export const affiliateDiscountRedemptions = pgTable(
  "affiliate_discount_redemptions",
  {
    id: uuid("id").primaryKey(),
    obligationId: uuid("obligation_id")
      .notNull()
      .unique()
      .references(() => billingObligations.id),
    discountVersionId: uuid("discount_version_id")
      .notNull()
      .references(() => affiliateDiscountVersions.id),
    amount: numeric("amount", { precision: 24, scale: 8, mode: "string" }).notNull(),
    state: text("state").$type<AffiliateDiscountRedemptionState>().notNull(),
    paymentId: uuid("payment_id")
      .unique()
      .references(() => payments.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (t) => [
    check(
      "affiliate_discount_redemptions_check",
      sql`${t.amount} > 0 AND ${t.amount} <> 'NaN'::numeric AND ${t.state} IN ('RESERVED', 'COMMITTED', 'RELEASED') AND ((${t.state} = 'COMMITTED') = (${t.paymentId} IS NOT NULL)) AND ((${t.state} = 'RESERVED') = (${t.resolvedAt} IS NULL))`,
    ),
  ],
);

export type AffiliateDiscountRedemption = typeof affiliateDiscountRedemptions.$inferSelect;
export type NewAffiliateDiscountRedemption = typeof affiliateDiscountRedemptions.$inferInsert;
