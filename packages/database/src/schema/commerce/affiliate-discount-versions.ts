import { sql } from "drizzle-orm";
import {
  check,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { adminIdentities } from "../identity/admin-identities.js";
import { adminAuditEvents } from "../operations/admin-audit-events.js";
import { affiliateCodes } from "./affiliate-codes.js";

export const AFFILIATE_DISCOUNT_SCOPES = ["GLOBAL", "CODE"] as const;
export const AFFILIATE_DISCOUNT_STATUSES = ["DRAFT", "ACTIVE", "SUPERSEDED", "DISABLED"] as const;
export type AffiliateDiscountScope = (typeof AFFILIATE_DISCOUNT_SCOPES)[number];
export type AffiliateDiscountStatus = (typeof AFFILIATE_DISCOUNT_STATUSES)[number];

const money = (name: string) => numeric(name, { precision: 24, scale: 8, mode: "string" });
const NIL_UUID = sql`'00000000-0000-0000-0000-000000000000'::uuid`;

/** Migration 0063 (D10): versioned affiliate discount configuration. Nothing activates incomplete; no default exists. */
export const affiliateDiscountVersions = pgTable(
  "affiliate_discount_versions",
  {
    id: uuid("id").primaryKey(),
    scope: text("scope").$type<AffiliateDiscountScope>().notNull(),
    affiliateCodeId: uuid("affiliate_code_id").references(() => affiliateCodes.id),
    versionNumber: integer("version_number").notNull(),
    status: text("status").$type<AffiliateDiscountStatus>().notNull(),
    discountType: text("discount_type"),
    value: money("value"),
    capKind: text("cap_kind"),
    capUsd: money("cap_usd"),
    validFrom: timestamp("valid_from", { withTimezone: true }),
    validUntil: timestamp("valid_until", { withTimezone: true }),
    eligiblePlans: text("eligible_plans").array(),
    eligibleSizes: numeric("eligible_sizes", { precision: 24, scale: 8, mode: "string" }).array(),
    eligiblePurposes: text("eligible_purposes").array(),
    reason: text("reason").notNull(),
    draftedByAdminId: uuid("drafted_by_admin_id")
      .notNull()
      .references(() => adminIdentities.id),
    activatedByAdminId: uuid("activated_by_admin_id").references(() => adminIdentities.id),
    activationAuditEventId: uuid("activation_audit_event_id").references(() => adminAuditEvents.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    activatedAt: timestamp("activated_at", { withTimezone: true }),
    supersededAt: timestamp("superseded_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("affiliate_discount_versions_number_unique").on(
      t.scope,
      sql`COALESCE(${t.affiliateCodeId}, ${NIL_UUID})`,
      t.versionNumber,
    ),
    uniqueIndex("affiliate_discount_versions_active_unique")
      .on(t.scope, sql`COALESCE(${t.affiliateCodeId}, ${NIL_UUID})`)
      .where(sql`${t.status} = 'ACTIVE'`),
    check(
      "affiliate_discount_versions_scope_check",
      sql`${t.scope} IN ('GLOBAL', 'CODE') AND ((${t.scope} = 'GLOBAL') = (${t.affiliateCodeId} IS NULL)) AND ${t.versionNumber} >= 1`,
    ),
    check(
      "affiliate_discount_versions_status_check",
      sql`${t.status} IN ('DRAFT', 'ACTIVE', 'SUPERSEDED', 'DISABLED') AND ((${t.status} = 'DRAFT') = (${t.activatedAt} IS NULL)) AND ((${t.status} IN ('SUPERSEDED', 'DISABLED')) = (${t.supersededAt} IS NOT NULL)) AND ((${t.status} = 'DRAFT') OR (${t.activatedByAdminId} IS NOT NULL AND ${t.activationAuditEventId} IS NOT NULL))`,
    ),
    check(
      "affiliate_discount_versions_complete_check",
      sql`${t.status} = 'DRAFT' OR (${t.discountType} IS NOT NULL AND ${t.discountType} IN ('PERCENTAGE', 'FIXED') AND ${t.value} IS NOT NULL AND ${t.value} > 0 AND ${t.value} <> 'NaN'::numeric AND (${t.discountType} = 'FIXED' OR ${t.value} <= 100) AND ${t.capKind} IS NOT NULL AND ${t.capKind} IN ('NONE', 'USD_MAX') AND ((${t.capKind} = 'USD_MAX') = (${t.capUsd} IS NOT NULL)) AND (${t.capUsd} IS NULL OR ${t.capUsd} > 0) AND (${t.discountType} = 'PERCENTAGE' OR ${t.capKind} = 'NONE') AND ${t.validFrom} IS NOT NULL AND (${t.validUntil} IS NULL OR ${t.validUntil} > ${t.validFrom}) AND ${t.eligiblePlans} IS NOT NULL AND cardinality(${t.eligiblePlans}) > 0 AND ${t.eligiblePlans} <@ ARRAY['ONE_STEP', 'TWO_STEP'] AND ${t.eligibleSizes} IS NOT NULL AND cardinality(${t.eligibleSizes}) > 0 AND ${t.eligibleSizes} <@ ARRAY[10000, 25000, 50000, 100000, 200000]::numeric[] AND ${t.eligiblePurposes} IS NOT NULL AND cardinality(${t.eligiblePurposes}) > 0 AND ${t.eligiblePurposes} <@ ARRAY['PURCHASE', 'RENEWAL', 'REACTIVATION'])`,
    ),
  ],
);

export type AffiliateDiscountVersion = typeof affiliateDiscountVersions.$inferSelect;
export type NewAffiliateDiscountVersion = typeof affiliateDiscountVersions.$inferInsert;
