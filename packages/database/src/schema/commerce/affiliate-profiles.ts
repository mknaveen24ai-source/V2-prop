import { sql } from "drizzle-orm";
import { bigint, check, numeric, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { users } from "../identity/users.js";

export const AFFILIATE_PROFILE_STATUSES = ["ACTIVE", "INACTIVE"] as const;
export type AffiliateProfileStatus = (typeof AFFILIATE_PROFILE_STATUSES)[number];

export const affiliateProfiles = pgTable(
  "affiliate_profiles",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .unique()
      .references(() => users.id, { onDelete: "no action", onUpdate: "no action" }),
    status: text("status").$type<AffiliateProfileStatus>().notNull(),
    qualifyingPurchaseCountProjection: bigint("qualifying_purchase_count_projection", {
      mode: "bigint",
    })
      .default(sql`0`)
      .notNull(),
    commissionOverridePct: numeric("commission_override_pct", {
      precision: 12,
      scale: 8,
      mode: "string",
    }),
    overrideEffectiveAt: timestamp("override_effective_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (table) => [
    check("affiliate_profiles_status_check", sql`${table.status} IN ('ACTIVE', 'INACTIVE')`),
    check(
      "affiliate_profiles_qualifying_purchase_count_check",
      sql`${table.qualifyingPurchaseCountProjection} >= 0`,
    ),
    check(
      "affiliate_profiles_commission_override_pct_check",
      sql`${table.commissionOverridePct} IS NULL OR ${table.commissionOverridePct} >= 0`,
    ),
    check("affiliate_profiles_version_check", sql`${table.version} >= 0`),
  ],
);

export type AffiliateProfile = typeof affiliateProfiles.$inferSelect;
export type NewAffiliateProfile = typeof affiliateProfiles.$inferInsert;
