import { sql } from "drizzle-orm";
import { bigint, check, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { adminIdentities } from "../identity/admin-identities.js";
import { accountLifecycles } from "./account-lifecycles.js";

export const ACCOUNT_LIFECYCLE_HOLD_REASONS = [
  "SUBSCRIPTION_EXPIRY",
  "EVALUATION_QUALIFICATION",
  "PAYOUT_PROCEED_REQUIRED",
] as const;
export const ACCOUNT_LIFECYCLE_HOLD_STATUSES = ["ACTIVE", "RELEASED"] as const;
export const ACCOUNT_LIFECYCLE_HOLD_RELEASE_ACTORS = ["ADMIN", "SYSTEM"] as const;
export type AccountLifecycleHoldReason = (typeof ACCOUNT_LIFECYCLE_HOLD_REASONS)[number];
export type AccountLifecycleHoldStatus = (typeof ACCOUNT_LIFECYCLE_HOLD_STATUSES)[number];
export type AccountLifecycleHoldReleaseActor =
  (typeof ACCOUNT_LIFECYCLE_HOLD_RELEASE_ACTORS)[number];

/** Lifecycle-owned restrictions, separate from account_risk_holds (spec 22). Release proof is
 * write-once; a payout hold is released only by an Admin with a Proceed authorization. */
export const accountLifecycleHolds = pgTable(
  "account_lifecycle_holds",
  {
    id: uuid("id").primaryKey(),
    lifecycleId: uuid("lifecycle_id")
      .notNull()
      .references(() => accountLifecycles.id, { onDelete: "no action", onUpdate: "no action" }),
    reason: text("reason").$type<AccountLifecycleHoldReason>().notNull(),
    sourceOperationKey: text("source_operation_key").notNull(),
    status: text("status").$type<AccountLifecycleHoldStatus>().default("ACTIVE").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .default(sql`clock_timestamp()`)
      .notNull(),
    releasedAt: timestamp("released_at", { withTimezone: true }),
    releaseActorType: text("release_actor_type").$type<AccountLifecycleHoldReleaseActor>(),
    releasedByAdminId: uuid("released_by_admin_id").references(() => adminIdentities.id, {
      onDelete: "no action",
      onUpdate: "no action",
    }),
    releaseOperationId: uuid("release_operation_id"),
    releaseAuditEventId: uuid("release_audit_event_id"),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (t) => [
    uniqueIndex("account_lifecycle_holds_active_unique")
      .on(t.lifecycleId, t.reason, t.sourceOperationKey)
      .where(sql`${t.status} = 'ACTIVE'`),
    check(
      "account_lifecycle_holds_reason_check",
      sql`${t.reason} IN ('SUBSCRIPTION_EXPIRY', 'EVALUATION_QUALIFICATION', 'PAYOUT_PROCEED_REQUIRED')`,
    ),
    check("account_lifecycle_holds_status_check", sql`${t.status} IN ('ACTIVE', 'RELEASED')`),
    check("account_lifecycle_holds_version_check", sql`${t.version} >= 0`),
  ],
);
export type AccountLifecycleHold = typeof accountLifecycleHolds.$inferSelect;
export type NewAccountLifecycleHold = typeof accountLifecycleHolds.$inferInsert;
