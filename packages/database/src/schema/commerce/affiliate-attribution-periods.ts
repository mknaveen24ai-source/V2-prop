import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "../identity/users.js";
import { affiliateCodes } from "./affiliate-codes.js";
import { affiliateProfiles } from "./affiliate-profiles.js";

export const AFFILIATE_ATTRIBUTION_SOURCES = ["CHECKOUT", "CODE_ENTRY"] as const;
export type AffiliateAttributionSource = (typeof AFFILIATE_ATTRIBUTION_SOURCES)[number];

/** Migration 0063: the 90-day (2,160 h) attribution window recorded by the server (D13). A new valid code supersedes the old row. */
export const affiliateAttributionPeriods = pgTable(
  "affiliate_attribution_periods",
  {
    id: uuid("id").primaryKey(),
    affiliateId: uuid("affiliate_id")
      .notNull()
      .references(() => affiliateProfiles.id, { onDelete: "no action", onUpdate: "no action" }),
    affiliateCodeId: uuid("affiliate_code_id")
      .notNull()
      .references(() => affiliateCodes.id, { onDelete: "no action", onUpdate: "no action" }),
    buyerUserId: uuid("buyer_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "no action", onUpdate: "no action" }),
    codeUsed: text("code_used").notNull(),
    source: text("source").$type<AffiliateAttributionSource>().notNull(),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    supersededAt: timestamp("superseded_at", { withTimezone: true }),
    supersededById: uuid("superseded_by_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    foreignKey({
      name: "affiliate_attribution_periods_superseded_by_fk",
      columns: [t.supersededById],
      foreignColumns: [t.id],
    }),
    uniqueIndex("affiliate_attribution_periods_current_unique")
      .on(t.buyerUserId)
      .where(sql`${t.supersededAt} IS NULL`),
    index("affiliate_attribution_periods_affiliate_idx").on(t.affiliateId, t.recordedAt),
    check(
      "affiliate_attribution_periods_source_check",
      sql`${t.source} IN ('CHECKOUT', 'CODE_ENTRY')`,
    ),
    check(
      "affiliate_attribution_periods_expiry_check",
      sql`${t.expiresAt} = ${t.recordedAt} + interval '2160 hours'`,
    ),
    check(
      "affiliate_attribution_periods_superseded_check",
      sql`(${t.supersededAt} IS NULL) = (${t.supersededById} IS NULL) AND (${t.supersededAt} IS NULL OR ${t.supersededAt} >= ${t.recordedAt})`,
    ),
  ],
);

export type AffiliateAttributionPeriod = typeof affiliateAttributionPeriods.$inferSelect;
export type NewAffiliateAttributionPeriod = typeof affiliateAttributionPeriods.$inferInsert;
