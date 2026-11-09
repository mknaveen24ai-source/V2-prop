import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  numeric,
  jsonb,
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

export interface CouponCampaignTerms {
  productIds: string[];
  accountSizes: string[];
  allActiveProducts: boolean;
  purposes: ("SUBSCRIPTION_PURCHASE" | "SUBSCRIPTION_RENEWAL" | "FUNDED_UNLOCK")[];
  renewalStages?: ("EVALUATION" | "FUNDED")[] | undefined;
  firstPurchaseOnly: boolean;
  customerIds: string[];
}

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
    campaignName: text("campaign_name"),
    description: text("description"),
    draft: boolean("draft").default(true).notNull(),
    terms: jsonb("terms").$type<CouponCampaignTerms>(),
    budget: numeric("budget", { precision: 24, scale: 8, mode: "string" }),
    freeGrantApprovedBy: uuid("free_grant_approved_by").references(() => adminIdentities.id),
    updatedByAdminId: uuid("updated_by_admin_id").references(() => adminIdentities.id),
    active: boolean("active").notNull(),
    weeklyPeriodStart: timestamp("weekly_period_start", { withTimezone: true }),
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
    check(
      "coupons_v2_terms_check",
      sql`${table.terms} IS NULL OR (
      ${table.campaignName} IS NOT NULL AND length(${table.campaignName}) > 0
      AND jsonb_typeof(${table.terms})='object'
      AND ${table.terms} ?& ARRAY['productIds','accountSizes','allActiveProducts','purposes','firstPurchaseOnly','customerIds']
      AND jsonb_typeof(${table.terms}->'productIds')='array' AND jsonb_typeof(${table.terms}->'accountSizes')='array'
      AND jsonb_typeof(${table.terms}->'purposes')='array' AND jsonb_array_length(${table.terms}->'purposes')>0
      AND jsonb_typeof(${table.terms}->'customerIds')='array'
      AND (${table.terms}->>'allActiveProducts')::boolean IS NOT NULL AND (${table.terms}->>'firstPurchaseOnly')::boolean IS NOT NULL
      AND (${table.globalUsageLimit} IS NULL OR ${table.globalUsageLimit}>0)
      AND NOT (${table.active} AND ${table.draft})
      AND ${table.codeNormalized} ~ '^[A-Z0-9_-]{3,64}$' AND ${table.codeNormalized}=upper(trim(${table.codeDisplay}))
      AND ${table.discountValue} > 0 AND ${table.discountValue} <> 'NaN'::numeric
      AND (${table.discountType} <> 'PERCENTAGE' OR ${table.discountValue} BETWEEN 1 AND 100)
      AND (${table.budget} IS NULL OR (${table.budget} > 0 AND ${table.budget} <> 'NaN'::numeric))
      AND NOT (${table.terms} ?| ARRAY['perCustomerLimit','eligiblePeriods','durationEndsAt'])
      AND ${table.reusePolicy}='ONE_TIME_PER_USER'
      AND ${table.startsAt} IS NOT NULL AND ${table.expiresAt} IS NOT NULL AND ${table.startsAt} < ${table.expiresAt}
      AND (
        (${table.weeklyPeriodStart} IS NOT NULL
          AND date_trunc('week',${table.weeklyPeriodStart} AT TIME ZONE 'UTC')=${table.weeklyPeriodStart} AT TIME ZONE 'UTC'
          AND ${table.startsAt} >= ${table.weeklyPeriodStart} - interval '48 hours' AND ${table.expiresAt} <= ${table.weeklyPeriodStart})
        OR (${table.weeklyPeriodStart} IS NULL AND NOT ((${table.terms}->'purposes') ? 'FUNDED_UNLOCK')
          AND (${table.terms}->'purposes') <@ '["SUBSCRIPTION_PURCHASE","SUBSCRIPTION_RENEWAL"]'::jsonb)
      )
    )`,
    ),
    check("coupons_version_check", sql`${table.version} >= 0`),
  ],
);

export type Coupon = typeof coupons.$inferSelect;
export type NewCoupon = typeof coupons.$inferInsert;
