import { sql } from "drizzle-orm";
import { check, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { weeklySubscriptions } from "../billing/subscriptions.js";
import { accountLifecycles } from "./account-lifecycles.js";
import { tradingAccounts } from "./trading-accounts.js";
import type { TradingAccountStatus } from "./trading-accounts.js";

export const ACCOUNT_LIFECYCLE_ADOPTION_DISPOSITIONS = ["ADOPTED", "QUARANTINED"] as const;
export type AccountLifecycleAdoptionDisposition =
  (typeof ACCOUNT_LIFECYCLE_ADOPTION_DISPOSITIONS)[number];

/** Immutable adoption/quarantine evidence for existing accounts (spec 8.2 steps 3 to 5). Empty until
 * Phase 9. Precedent: funded_risk_policy_adoptions. */
export const accountLifecycleAdoptions = pgTable(
  "account_lifecycle_adoptions",
  {
    tradingAccountId: uuid("trading_account_id")
      .primaryKey()
      .references(() => tradingAccounts.id, { onDelete: "no action", onUpdate: "no action" }),
    lifecycleId: uuid("lifecycle_id").references(() => accountLifecycles.id, {
      onDelete: "no action",
      onUpdate: "no action",
    }),
    subscriptionId: uuid("subscription_id").references(() => weeklySubscriptions.id, {
      onDelete: "no action",
      onUpdate: "no action",
    }),
    policyVersion: text("policy_version").notNull(),
    previousAccountStatus: text("previous_account_status").$type<TradingAccountStatus>().notNull(),
    derivedActivatedAt: timestamp("derived_activated_at", { withTimezone: true }),
    derivedLastQualifyingActivityAt: timestamp("derived_last_qualifying_activity_at", {
      withTimezone: true,
    }),
    disposition: text("disposition").$type<AccountLifecycleAdoptionDisposition>().notNull(),
    reason: text("reason"),
    evidence: jsonb("evidence").notNull(),
    evidenceSha256: text("evidence_sha256").notNull(),
    adoptedAt: timestamp("adopted_at", { withTimezone: true })
      .default(sql`clock_timestamp()`)
      .notNull(),
  },
  (t) => [
    check(
      "account_lifecycle_adoptions_disposition_check",
      sql`${t.disposition} IN ('ADOPTED', 'QUARANTINED')`,
    ),
  ],
);
export type AccountLifecycleAdoption = typeof accountLifecycleAdoptions.$inferSelect;
export type NewAccountLifecycleAdoption = typeof accountLifecycleAdoptions.$inferInsert;
