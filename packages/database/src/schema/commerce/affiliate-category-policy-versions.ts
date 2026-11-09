import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { adminIdentities } from "../identity/admin-identities.js";
import { adminAuditEvents } from "../operations/admin-audit-events.js";

export const AFFILIATE_CATEGORY_POLICY_STATUSES = ["DRAFT", "ACTIVE", "SUPERSEDED"] as const;
export type AffiliateCategoryPolicyStatus = (typeof AFFILIATE_CATEGORY_POLICY_STATUSES)[number];

/** Migration 0063 (D18): commission-category policy. NULL values are unset; no default exists anywhere. */
export const affiliateCategoryPolicyVersions = pgTable(
  "affiliate_category_policy_versions",
  {
    id: uuid("id").primaryKey(),
    versionNumber: integer("version_number").notNull().unique(),
    status: text("status").$type<AffiliateCategoryPolicyStatus>().notNull(),
    multiweekFirstPurchaseAllocation: jsonb("multiweek_first_purchase_allocation"),
    firstFundedActivationCategory: text("first_funded_activation_category"),
    reactivationCountsTowardRenewals: boolean("reactivation_counts_toward_renewals"),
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
    uniqueIndex("affiliate_category_policy_active_unique")
      .on(sql`(1)`)
      .where(sql`${t.status} = 'ACTIVE'`),
    check(
      "affiliate_category_policy_status_check",
      sql`${t.status} IN ('DRAFT', 'ACTIVE', 'SUPERSEDED') AND ${t.versionNumber} >= 1 AND ((${t.status} = 'DRAFT' AND ${t.activatedAt} IS NULL AND ${t.supersededAt} IS NULL AND ${t.activatedByAdminId} IS NULL) OR (${t.status} = 'ACTIVE' AND ${t.activatedAt} IS NOT NULL AND ${t.supersededAt} IS NULL AND ${t.activatedByAdminId} IS NOT NULL AND ${t.activationAuditEventId} IS NOT NULL) OR (${t.status} = 'SUPERSEDED' AND ${t.activatedAt} IS NOT NULL AND ${t.supersededAt} IS NOT NULL))`,
    ),
    check(
      "affiliate_category_policy_values_check",
      sql`(${t.multiweekFirstPurchaseAllocation} IS NULL OR jsonb_typeof(${t.multiweekFirstPurchaseAllocation}) = 'object') AND (${t.firstFundedActivationCategory} IS NULL OR ${t.firstFundedActivationCategory} IN ('FIRST_PURCHASE', 'ORDINARY_RENEWAL', 'REACTIVATION'))`,
    ),
  ],
);

export type AffiliateCategoryPolicyVersion = typeof affiliateCategoryPolicyVersions.$inferSelect;
export type NewAffiliateCategoryPolicyVersion = typeof affiliateCategoryPolicyVersions.$inferInsert;
