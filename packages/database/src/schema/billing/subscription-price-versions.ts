import { sql } from "drizzle-orm";
import {
  check,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { adminIdentities } from "../identity/admin-identities.js";

export const SUBSCRIPTION_PRICE_PLANS = ["ONE_STEP", "TWO_STEP"] as const;
export const SUBSCRIPTION_PRICE_STATUSES = ["PUBLISHED", "RETIRED"] as const;
export type SubscriptionPricePlan = (typeof SUBSCRIPTION_PRICE_PLANS)[number];
export type SubscriptionPriceStatus = (typeof SUBSCRIPTION_PRICE_STATUSES)[number];

/** PV-ROLLING-MODEL-002 Phase 5 (migration 0063): versioned unit-price catalog (spec 9.1). Immutable except PUBLISHED -> RETIRED. */
export const subscriptionPriceVersions = pgTable(
  "subscription_price_versions",
  {
    id: uuid("id").primaryKey(),
    plan: text("plan").$type<SubscriptionPricePlan>().notNull(),
    accountSize: numeric("account_size", { precision: 24, scale: 8, mode: "string" }).notNull(),
    version: integer("version").notNull(),
    unitPrice: numeric("unit_price", { precision: 24, scale: 8, mode: "string" }).notNull(),
    currency: text("currency").default("USD").notNull(),
    status: text("status").$type<SubscriptionPriceStatus>().notNull(),
    effectiveFrom: timestamp("effective_from", { withTimezone: true }).notNull(),
    retiredAt: timestamp("retired_at", { withTimezone: true }),
    reason: text("reason").notNull(),
    createdByAdminId: uuid("created_by_admin_id").references(() => adminIdentities.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    unique("subscription_price_versions_unique").on(t.plan, t.accountSize, t.version),
    uniqueIndex("subscription_price_versions_published_unique")
      .on(t.plan, t.accountSize)
      .where(sql`${t.status} = 'PUBLISHED'`),
    check("subscription_price_versions_plan_check", sql`${t.plan} IN ('ONE_STEP', 'TWO_STEP')`),
    check(
      "subscription_price_versions_size_check",
      sql`${t.accountSize} IN (10000, 25000, 50000, 100000, 200000)`,
    ),
    check("subscription_price_versions_version_check", sql`${t.version} >= 1`),
    check(
      "subscription_price_versions_price_check",
      sql`${t.unitPrice} > 0 AND ${t.unitPrice} <> 'NaN'::numeric`,
    ),
    check("subscription_price_versions_currency_check", sql`${t.currency} = 'USD'`),
    check("subscription_price_versions_status_check", sql`${t.status} IN ('PUBLISHED', 'RETIRED')`),
    check(
      "subscription_price_versions_retired_check",
      sql`(${t.status} = 'RETIRED') = (${t.retiredAt} IS NOT NULL)`,
    ),
    check(
      "subscription_price_versions_actor_check",
      sql`${t.version} = 1 OR ${t.createdByAdminId} IS NOT NULL`,
    ),
    check("subscription_price_versions_reason_check", sql`length(${t.reason}) BETWEEN 3 AND 1000`),
  ],
);

export type SubscriptionPriceVersion = typeof subscriptionPriceVersions.$inferSelect;
export type NewSubscriptionPriceVersion = typeof subscriptionPriceVersions.$inferInsert;
