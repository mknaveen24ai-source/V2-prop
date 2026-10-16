import { sql } from "drizzle-orm";
import {
  pgTable,
  uuid,
  text,
  jsonb,
  numeric,
  timestamp,
  check,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { coupons } from "./coupons.js";
import { users } from "../identity/users.js";
import { adminIdentities } from "../identity/admin-identities.js";
import { billingObligations, weeklySubscriptions } from "../billing/subscriptions.js";
import { payments } from "./payments.js";
const money = (n: string) => numeric(n, { precision: 24, scale: 8, mode: "string" });
const instant = (n: string) => timestamp(n, { withTimezone: true });
export const couponReservations = pgTable(
  "coupon_reservations",
  {
    id: uuid("id").primaryKey(),
    couponId: uuid("coupon_id")
      .notNull()
      .references(() => coupons.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    obligationId: uuid("obligation_id")
      .notNull()
      .unique()
      .references(() => billingObligations.id),
    baseAmount: money("base_amount").notNull(),
    discountAmount: money("discount_amount").notNull(),
    finalAmount: money("final_amount").notNull(),
    couponSnapshot: jsonb("coupon_snapshot").notNull(),
    state: text("state").notNull(),
    createdAt: instant("created_at").notNull(),
    resolvedAt: instant("resolved_at"),
  },
  (t) => [
    uniqueIndex("coupon_reservations_customer_once_idx")
      .on(t.couponId, t.userId)
      .where(sql`${t.state} <> 'RELEASED'`),
    index("coupon_reservations_capacity_idx").on(t.couponId, t.userId, t.state),
    check(
      "coupon_reservations_amount_check",
      sql`${t.baseAmount} > 0 AND ${t.discountAmount} > 0 AND ${t.discountAmount} <= ${t.baseAmount} AND ${t.finalAmount} = ${t.baseAmount}-${t.discountAmount} AND ${t.baseAmount} <> 'NaN'::numeric`,
    ),
    check(
      "coupon_reservations_state_check",
      sql`${t.state} IN ('HELD','REDEEMED','RELEASED') AND ((${t.state} = 'HELD') = (${t.resolvedAt} IS NULL))`,
    ),
  ],
);
export const couponGrants = pgTable(
  "coupon_grants",
  {
    id: uuid("id").primaryKey(),
    reservationId: uuid("reservation_id")
      .notNull()
      .unique()
      .references(() => couponReservations.id),
    obligationId: uuid("obligation_id")
      .notNull()
      .unique()
      .references(() => billingObligations.id),
    subscriptionId: uuid("subscription_id")
      .notNull()
      .references(() => weeklySubscriptions.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    consideration: money("consideration").notNull(),
    couponSnapshot: jsonb("coupon_snapshot").notNull(),
    createdAt: instant("created_at").notNull(),
  },
  (t) => [check("coupon_grants_zero_check", sql`${t.consideration} = 0`)],
);
export const couponCampaignAudit = pgTable(
  "coupon_campaign_audit",
  {
    id: uuid("id").primaryKey(),
    couponId: uuid("coupon_id")
      .notNull()
      .references(() => coupons.id),
    adminId: uuid("admin_id")
      .notNull()
      .references(() => adminIdentities.id),
    reason: text("reason").notNull(),
    before: jsonb("before"),
    after: jsonb("after").notNull(),
    createdAt: instant("created_at").notNull(),
  },
  (t) => [check("coupon_campaign_audit_reason_check", sql`length(trim(${t.reason})) >= 3`)],
);
export const couponBillingRedemptions = pgTable(
  "coupon_billing_redemptions",
  {
    id: uuid("id").primaryKey(),
    reservationId: uuid("reservation_id")
      .notNull()
      .unique()
      .references(() => couponReservations.id),
    paymentId: uuid("payment_id")
      .unique()
      .references(() => payments.id),
    grantId: uuid("grant_id")
      .unique()
      .references(() => couponGrants.id),
    redeemedAt: instant("redeemed_at").notNull(),
  },
  (t) => [
    check(
      "coupon_billing_redemptions_authority_check",
      sql`(${t.paymentId} IS NULL) <> (${t.grantId} IS NULL)`,
    ),
  ],
);
