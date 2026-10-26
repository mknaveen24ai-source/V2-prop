import { sql } from "drizzle-orm";
import { check, index, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { adminIdentities } from "../identity/admin-identities.js";
import { payoutProviderTransfers } from "./payout-provider-transfers.js";
import { payoutRequests } from "./payout-requests.js";

export const PAYOUT_RECONCILIATION_RESOLUTION_ACTIONS = ["REQUEUE", "CORRECT_REFERENCE"] as const;

export type PayoutReconciliationResolutionAction =
  (typeof PAYOUT_RECONCILIATION_RESOLUTION_ACTIONS)[number];

/**
 * P-02: the only way a final reconciliation result is reopened (migration 0055). Append-only. A
 * resolution never records an outcome: it sends the transfer back to PENDING so chain data
 * decides again, optionally with a corrected transaction reference.
 */
export const payoutReconciliationResolutions = pgTable(
  "payout_reconciliation_resolutions",
  {
    id: uuid("id").primaryKey(),
    transferId: uuid("transfer_id")
      .notNull()
      .references(() => payoutProviderTransfers.id, {
        onDelete: "no action",
        onUpdate: "no action",
      }),
    payoutId: uuid("payout_id")
      .notNull()
      .references(() => payoutRequests.id, { onDelete: "no action", onUpdate: "no action" }),
    adminId: uuid("admin_id")
      .notNull()
      .references(() => adminIdentities.id, { onDelete: "no action", onUpdate: "no action" }),
    action: text("action").$type<PayoutReconciliationResolutionAction>().notNull(),
    previousStatus: text("previous_status").notNull(),
    previousEvidence: jsonb("previous_evidence").notNull(),
    previousProviderReference: text("previous_provider_reference"),
    newProviderReference: text("new_provider_reference"),
    reason: text("reason").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .default(sql`clock_timestamp()`)
      .notNull(),
  },
  (table) => [
    index("payout_reconciliation_resolutions_transfer_idx").on(
      table.transferId,
      table.createdAt.desc(),
    ),
    check(
      "payout_reconciliation_resolutions_action_check",
      sql`${table.action} IN ('REQUEUE', 'CORRECT_REFERENCE')`,
    ),
    check(
      "payout_reconciliation_resolutions_reason_check",
      sql`length(${table.reason}) BETWEEN 20 AND 4000`,
    ),
  ],
);

export type PayoutReconciliationResolution = typeof payoutReconciliationResolutions.$inferSelect;
export type NewPayoutReconciliationResolution = typeof payoutReconciliationResolutions.$inferInsert;
