import { sql } from "drizzle-orm";
import { check, index, jsonb, numeric, pgTable, timestamp, uuid } from "drizzle-orm/pg-core";
import { users } from "../identity/users.js";
import { challengeOrders } from "./challenge-orders.js";
import { coupons } from "./coupons.js";

export const couponRedemptions = pgTable(
  "coupon_redemptions",
  {
    id: uuid("id").primaryKey(),
    couponId: uuid("coupon_id")
      .notNull()
      .references(() => coupons.id, { onDelete: "no action", onUpdate: "no action" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "no action", onUpdate: "no action" }),
    challengeOrderId: uuid("challenge_order_id")
      .notNull()
      .unique()
      .references(() => challengeOrders.id, { onDelete: "no action", onUpdate: "no action" }),
    baseAmount: numeric("base_amount", { precision: 24, scale: 8, mode: "string" }).notNull(),
    discountAmount: numeric("discount_amount", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
    finalAmount: numeric("final_amount", { precision: 24, scale: 8, mode: "string" }).notNull(),
    couponSnapshot: jsonb("coupon_snapshot").notNull(),
    redeemedAt: timestamp("redeemed_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("coupon_redemptions_coupon_user_redeemed_idx").on(
      table.couponId,
      table.userId,
      table.redeemedAt,
    ),
    check("coupon_redemptions_base_amount_check", sql`${table.baseAmount} >= 0`),
    check("coupon_redemptions_discount_amount_check", sql`${table.discountAmount} >= 0`),
    check("coupon_redemptions_final_amount_check", sql`${table.finalAmount} >= 0`),
    check(
      "coupon_redemptions_discount_not_above_base_check",
      sql`${table.discountAmount} <= ${table.baseAmount}`,
    ),
    check(
      "coupon_redemptions_amount_equation_check",
      sql`${table.finalAmount} = ${table.baseAmount} - ${table.discountAmount}`,
    ),
  ],
);

export type CouponRedemption = typeof couponRedemptions.$inferSelect;
export type NewCouponRedemption = typeof couponRedemptions.$inferInsert;
