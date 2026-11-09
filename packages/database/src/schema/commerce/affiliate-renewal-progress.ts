import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  integer,
  numeric,
  pgTable,
  smallint,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { affiliateProfiles } from "./affiliate-profiles.js";

const money = (name: string) => numeric(name, { precision: 24, scale: 8, mode: "string" });

/** Migration 0063: one monotone progress row per affiliate (lifetime renewals, tier, recognized and withdrawn money). */
export const affiliateRenewalProgress = pgTable(
  "affiliate_renewal_progress",
  {
    affiliateId: uuid("affiliate_id")
      .primaryKey()
      .references(() => affiliateProfiles.id, { onDelete: "no action", onUpdate: "no action" }),
    lifetimeRenewals: bigint("lifetime_renewals", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
    achievedTier: smallint("achieved_tier").default(0).notNull(),
    commissionRecognized: money("commission_recognized").default("0").notNull(),
    withdrawalReserved: money("withdrawal_reserved").default("0").notNull(),
    withdrawalPaid: money("withdrawal_paid").default("0").notNull(),
    policyVersion: integer("policy_version").default(1).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (t) => [
    check(
      "affiliate_renewal_progress_count_check",
      sql`${t.lifetimeRenewals} >= 0 AND ${t.version} >= 0 AND ${t.policyVersion} = 1`,
    ),
    check(
      "affiliate_renewal_progress_tier_check",
      sql`${t.achievedTier} = public.affiliate_lifetime_tier(${t.lifetimeRenewals})`,
    ),
    check(
      "affiliate_renewal_progress_money_check",
      sql`${t.commissionRecognized} >= 0 AND ${t.withdrawalReserved} >= 0 AND ${t.withdrawalPaid} >= 0 AND ${t.commissionRecognized} <> 'NaN'::numeric AND ${t.withdrawalReserved} <> 'NaN'::numeric AND ${t.withdrawalPaid} <> 'NaN'::numeric AND ${t.commissionRecognized} >= ${t.withdrawalReserved} + ${t.withdrawalPaid}`,
    ),
  ],
);

export type AffiliateRenewalProgress = typeof affiliateRenewalProgress.$inferSelect;
export type NewAffiliateRenewalProgress = typeof affiliateRenewalProgress.$inferInsert;
