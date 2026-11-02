import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { adminIdentities } from "../identity/admin-identities.js";
import { accountLifecycleHolds } from "../trading/account-lifecycle-holds.js";
import { accountLifecycles } from "../trading/account-lifecycles.js";
import { payoutRequests } from "./payout-requests.js";

export const PAYOUT_PROCEED_PAYOUT_STATUSES = ["PAID", "REJECTED", "CANCELLED"] as const;
export type PayoutProceedPayoutStatus = (typeof PAYOUT_PROCEED_PAYOUT_STATUSES)[number];

/** Immutable Admin Proceed authorization: one row per payout hold release (spec 8.1, 15). */
export const payoutProceedAuthorizations = pgTable(
  "payout_proceed_authorizations",
  {
    id: uuid("id").primaryKey(),
    payoutRequestId: uuid("payout_request_id")
      .notNull()
      .references(() => payoutRequests.id, { onDelete: "no action", onUpdate: "no action" }),
    holdId: uuid("hold_id")
      .notNull()
      .references(() => accountLifecycleHolds.id, { onDelete: "no action", onUpdate: "no action" }),
    lifecycleId: uuid("lifecycle_id")
      .notNull()
      .references(() => accountLifecycles.id, { onDelete: "no action", onUpdate: "no action" }),
    adminIdentityId: uuid("admin_identity_id")
      .notNull()
      .references(() => adminIdentities.id, { onDelete: "no action", onUpdate: "no action" }),
    idempotencyKey: text("idempotency_key").notNull(),
    requestFingerprint: text("request_fingerprint").notNull(),
    expectedPayoutVersion: bigint("expected_payout_version", { mode: "bigint" }).notNull(),
    expectedLifecycleVersion: bigint("expected_lifecycle_version", { mode: "bigint" }).notNull(),
    payoutStatusAtAuthorization: text("payout_status_at_authorization")
      .$type<PayoutProceedPayoutStatus>()
      .notNull(),
    auditEventId: uuid("audit_event_id").notNull(),
    resultingPermissions: jsonb("resulting_permissions").notNull(),
    authorizedAt: timestamp("authorized_at", { withTimezone: true })
      .default(sql`clock_timestamp()`)
      .notNull(),
  },
  (t) => [
    unique("payout_proceed_authorizations_hold_unique").on(t.holdId),
    unique("payout_proceed_authorizations_idempotency_unique").on(t.idempotencyKey),
    index("payout_proceed_authorizations_payout_idx").on(t.payoutRequestId),
    check(
      "payout_proceed_authorizations_status_check",
      sql`${t.payoutStatusAtAuthorization} IN ('PAID', 'REJECTED', 'CANCELLED')`,
    ),
  ],
);
export type PayoutProceedAuthorization = typeof payoutProceedAuthorizations.$inferSelect;
export type NewPayoutProceedAuthorization = typeof payoutProceedAuthorizations.$inferInsert;
