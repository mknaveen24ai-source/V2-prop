import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  numeric,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { adminIdentities } from "../identity/admin-identities.js";

export const COUPON_DISCOUNT_TYPES = ["PERCENTAGE", "FIXED"] as const;
export const COUPON_REUSE_POLICIES = ["ONE_TIME_PER_USER", "REUSABLE"] as const;

export type CouponDiscountType = (typeof COUPON_DISCOUNT_TYPES)[number];
export type CouponReusePolicy = (typeof COUPON_REUSE_POLICIES)[number];

export const coupons = pgTable(
  "coupons",
  {
    id: uuid("id").primaryKey(),
    codeNormalized: text("code_normalized").notNull().unique(),
    codeDisplay: text("code_display").notNull(),
    discountType: text("discount_type").$type<CouponDiscountType>().notNull(),
    discountValue: numeric("discount_value", { precision: 24, scale: 8, mode: "string" }).notNull(),
    minimumPurchaseAmount: numeric("minimum_purchase_amount", {
      precision: 24,
      scale: 8,
      mode: "string",
    }),
    active: boolean("active").notNull(),
    startsAt: timestamp("starts_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    globalUsageLimit: bigint("global_usage_limit", { mode: "bigint" }),
    usageCount: bigint("usage_count", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
    reusePolicy: text("reuse_policy").$type<CouponReusePolicy>().notNull(),
    createdByAdminId: uuid("created_by_admin_id")
      .notNull()
      .references(() => adminIdentities.id, { onDelete: "no action", onUpdate: "no action" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (table) => [
    check("coupons_discount_type_check", sql`${table.discountType} IN ('PERCENTAGE', 'FIXED')`),
    check("coupons_discount_value_check", sql`${table.discountValue} >= 0`),
    check(
      "coupons_minimum_purchase_amount_check",
      sql`${table.minimumPurchaseAmount} IS NULL OR ${table.minimumPurchaseAmount} >= 0`,
    ),
    check(
      "coupons_global_usage_limit_check",
      sql`${table.globalUsageLimit} IS NULL OR ${table.globalUsageLimit} >= 0`,
    ),
    check("coupons_usage_count_check", sql`${table.usageCount} >= 0`),
    check(
      "coupons_reuse_policy_check",
      sql`${table.reusePolicy} IN ('ONE_TIME_PER_USER', 'REUSABLE')`,
    ),
    check(
      "coupons_validity_window_check",
      sql`${table.startsAt} IS NULL OR ${table.expiresAt} IS NULL OR ${table.expiresAt} > ${table.startsAt}`,
    ),
    check(
      "coupons_usage_within_limit_check",
      sql`${table.globalUsageLimit} IS NULL OR ${table.usageCount} <= ${table.globalUsageLimit}`,
    ),
    check("coupons_version_check", sql`${table.version} >= 0`),
  ],
);

export type Coupon = typeof coupons.$inferSelect;
export type NewCoupon = typeof coupons.$inferInsert;
