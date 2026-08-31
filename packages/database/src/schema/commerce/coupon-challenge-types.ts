import { sql } from "drizzle-orm";
import { check, pgTable, primaryKey, text, uuid } from "drizzle-orm/pg-core";
import { coupons } from "./coupons.js";

export const couponChallengeTypes = pgTable(
  "coupon_challenge_types",
  {
    couponId: uuid("coupon_id")
      .notNull()
      .references(() => coupons.id, { onDelete: "no action", onUpdate: "no action" }),
    challengeType: text("challenge_type").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.couponId, table.challengeType] }),
    check(
      "coupon_challenge_types_challenge_type_check",
      sql`${table.challengeType} IN ('ONE_STEP', 'TWO_STEP', 'THREE_STEP')`,
    ),
  ],
);

export type CouponChallengeType = typeof couponChallengeTypes.$inferSelect;
export type NewCouponChallengeType = typeof couponChallengeTypes.$inferInsert;
