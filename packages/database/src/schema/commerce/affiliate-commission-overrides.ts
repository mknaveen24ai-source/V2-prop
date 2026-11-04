import { sql } from "drizzle-orm";
import {
  boolean,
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
import { adminAuditEvents } from "../operations/admin-audit-events.js";
import { affiliateCodes } from "./affiliate-codes.js";

export const AFFILIATE_OVERRIDE_SOURCES = ["ADMIN", "PROFILE_ADOPTION"] as const;
export type AffiliateOverrideSource = (typeof AFFILIATE_OVERRIDE_SOURCES)[number];

/** Migration 0063: versioned per-code ordinary-renewal override (D8, 0-100 inclusive). Append-only; only superseded_at moves, once. */
export const affiliateCommissionOverrides = pgTable(
  "affiliate_commission_overrides",
  {
    id: uuid("id").primaryKey(),
    affiliateCodeId: uuid("affiliate_code_id")
      .notNull()
      .references(() => affiliateCodes.id, { onDelete: "no action", onUpdate: "no action" }),
    category: text("category").default("ORDINARY_RENEWAL").notNull(),
    versionNumber: integer("version_number").notNull(),
    active: boolean("active").notNull(),
    ratePct: numeric("rate_pct", { precision: 12, scale: 8, mode: "string" }),
    effectiveFrom: timestamp("effective_from", { withTimezone: true }).notNull(),
    supersededAt: timestamp("superseded_at", { withTimezone: true }),
    reason: text("reason").notNull(),
    source: text("source").$type<AffiliateOverrideSource>().notNull(),
    createdByAdminId: uuid("created_by_admin_id").references(() => adminIdentities.id),
    auditEventId: uuid("audit_event_id").references(() => adminAuditEvents.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    unique("affiliate_commission_overrides_unique").on(
      t.affiliateCodeId,
      t.category,
      t.versionNumber,
    ),
    uniqueIndex("affiliate_commission_overrides_current_unique")
      .on(t.affiliateCodeId, t.category)
      .where(sql`${t.supersededAt} IS NULL`),
    check("affiliate_commission_overrides_category_check", sql`${t.category} = 'ORDINARY_RENEWAL'`),
    check(
      "affiliate_commission_overrides_rate_check",
      sql`${t.versionNumber} >= 1 AND (${t.active} = (${t.ratePct} IS NOT NULL)) AND (${t.ratePct} IS NULL OR (${t.ratePct} BETWEEN 0 AND 100 AND ${t.ratePct} <> 'NaN'::numeric))`,
    ),
    check(
      "affiliate_commission_overrides_source_check",
      sql`(${t.source} = 'ADMIN' AND ${t.createdByAdminId} IS NOT NULL AND ${t.auditEventId} IS NOT NULL) OR ${t.source} = 'PROFILE_ADOPTION'`,
    ),
    check(
      "affiliate_commission_overrides_reason_check",
      sql`length(${t.reason}) BETWEEN 3 AND 1000`,
    ),
  ],
);

export type AffiliateCommissionOverride = typeof affiliateCommissionOverrides.$inferSelect;
export type NewAffiliateCommissionOverride = typeof affiliateCommissionOverrides.$inferInsert;
