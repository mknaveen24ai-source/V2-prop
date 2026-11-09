import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { billingObligations } from "../billing/subscriptions.js";
import { fundedResets } from "../funded/funded-resets.js";
import { users } from "../identity/users.js";
import { challengeCheckouts } from "./challenge-checkouts.js";
import { challengeResetOrders } from "./challenge-reset-orders.js";

export const PAYMENT_PURPOSES = [
  "CHALLENGE_PURCHASE",
  "CHALLENGE_RESET",
  "FUNDED_RESET",
  "SUBSCRIPTION_PURCHASE",
  "SUBSCRIPTION_RENEWAL",
  "FUNDED_UNLOCK",
  "FUNDED_ACTIVATION",
] as const;
export const PAYMENT_ASSETS = ["CRYPTO", "BTC", "USDT"] as const;
export const PAYMENT_STATUSES = [
  "CREATED",
  "CREATE_UNKNOWN",
  "AWAITING_PAYMENT",
  "DETECTED",
  "CONFIRMING",
  "CONFIRMED",
  "MISMATCH_REVIEW",
  "MANUAL_REVIEW",
  "EXPIRED",
  "FAILED",
  "REFUNDED",
] as const;

export type PaymentPurpose = (typeof PAYMENT_PURPOSES)[number];
export type PaymentAsset = (typeof PAYMENT_ASSETS)[number];
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const payments = pgTable(
  "payments",
  {
    id: uuid("id").primaryKey(),
    publicPaymentId: text("public_payment_id").notNull().unique(),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "no action", onUpdate: "no action" }),
    purpose: text("purpose").$type<PaymentPurpose>().notNull(),
    challengeCheckoutId: uuid("challenge_checkout_id").references(() => challengeCheckouts.id, {
      onDelete: "no action",
      onUpdate: "no action",
    }),
    challengeResetOrderId: uuid("challenge_reset_order_id").references(
      () => challengeResetOrders.id,
      { onDelete: "no action", onUpdate: "no action" },
    ),
    fundedResetId: uuid("funded_reset_id").references(() => fundedResets.id, {
      onDelete: "no action",
      onUpdate: "no action",
    }),
    billingObligationId: uuid("billing_obligation_id").references(() => billingObligations.id),
    asset: text("asset").$type<PaymentAsset>().notNull(),
    network: text("network"),
    expectedAssetQuantity: numeric("expected_asset_quantity", {
      precision: 38,
      scale: 18,
      mode: "string",
    }),
    receivedAssetQuantity: numeric("received_asset_quantity", {
      precision: 38,
      scale: 18,
      mode: "string",
    }),
    status: text("status").$type<PaymentStatus>().notNull(),
    provider: text("provider").notNull(),
    providerReference: text("provider_reference"),
    providerStatus: text("provider_status"),
    providerMetadata: jsonb("provider_metadata")
      .default(sql`'{}'::jsonb`)
      .notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    detectedAt: timestamp("detected_at", { withTimezone: true }),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    reconciledAt: timestamp("reconciled_at", { withTimezone: true }),
    lastProviderContactAt: timestamp("last_provider_contact_at", { withTimezone: true }),
    nextReconciliationAt: timestamp("next_reconciliation_at", { withTimezone: true }),
    reconciliationAttemptCount: bigint("reconciliation_attempt_count", { mode: "number" })
      .default(0)
      .notNull(),
    reconciliationClaimId: uuid("reconciliation_claim_id"),
    reconciliationClaimedAt: timestamp("reconciliation_claimed_at", { withTimezone: true }),
    manualReviewReason: text("manual_review_reason"),
    checkoutDeadlineAt: timestamp("checkout_deadline_at", { withTimezone: true }),
    providerExpiresAt: timestamp("provider_expires_at", { withTimezone: true }),
    quoteExpiresAt: timestamp("quote_expires_at", { withTimezone: true }),
    intentFingerprint: text("intent_fingerprint"),
    reconciliationConsecutiveFailures: integer("reconciliation_consecutive_failures")
      .default(0)
      .notNull(),
    reconciliationSuccessCount: bigint("reconciliation_success_count", { mode: "number" })
      .default(0)
      .notNull(),
    lastReconciliationSuccessAt: timestamp("last_reconciliation_success_at", {
      withTimezone: true,
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (table) => [
    uniqueIndex("payments_provider_reference_unique")
      .on(table.provider, table.providerReference)
      .where(sql`${table.providerReference} IS NOT NULL`),
    index("payments_user_created_idx").on(table.userId, table.createdAt.desc()),
    index("payments_status_created_idx").on(table.status, table.createdAt),
    index("payments_reconciliation_due_idx").on(table.nextReconciliationAt, table.status),
    uniqueIndex("payments_challenge_checkout_unique")
      .on(table.challengeCheckoutId)
      .where(sql`${table.purpose} = 'CHALLENGE_PURCHASE'`),
    uniqueIndex("payments_challenge_reset_order_unique")
      .on(table.challengeResetOrderId)
      .where(sql`${table.purpose} = 'CHALLENGE_RESET'`),
    uniqueIndex("payments_billing_obligation_unique")
      .on(table.billingObligationId)
      .where(sql`${table.billingObligationId} IS NOT NULL`),
    index("payments_funded_reset_idx").on(table.fundedResetId),
    uniqueIndex("payments_provider_intent_fingerprint_unique")
      .on(table.provider, table.intentFingerprint)
      .where(sql`${table.intentFingerprint} IS NOT NULL`),
    check("payments_asset_check", sql`${table.asset} IN ('CRYPTO', 'BTC', 'USDT')`),
    check(
      "payments_purpose_check",
      sql`${table.purpose} IN ('CHALLENGE_PURCHASE', 'CHALLENGE_RESET', 'FUNDED_RESET', 'SUBSCRIPTION_PURCHASE', 'SUBSCRIPTION_RENEWAL', 'FUNDED_UNLOCK', 'FUNDED_ACTIVATION')`,
    ),
    check(
      "payments_status_check",
      sql`${table.status} IN ('CREATED', 'CREATE_UNKNOWN', 'AWAITING_PAYMENT', 'DETECTED', 'CONFIRMING', 'CONFIRMED', 'MISMATCH_REVIEW', 'MANUAL_REVIEW', 'EXPIRED', 'FAILED', 'REFUNDED')`,
    ),
    check(
      "payments_expected_asset_quantity_check",
      sql`${table.expectedAssetQuantity} IS NULL OR ${table.expectedAssetQuantity} > 0`,
    ),
    check(
      "payments_received_asset_quantity_check",
      sql`${table.receivedAssetQuantity} IS NULL OR ${table.receivedAssetQuantity} >= 0`,
    ),
    check("payments_version_check", sql`${table.version} >= 0`),
    check(
      "payments_reconciliation_attempt_count_check",
      sql`${table.reconciliationAttemptCount} >= 0`,
    ),
    check(
      "payments_reconciliation_consecutive_failures_check",
      sql`${table.reconciliationConsecutiveFailures} >= 0`,
    ),
    check(
      "payments_reconciliation_success_count_check",
      sql`${table.reconciliationSuccessCount} >= 0`,
    ),
    check(
      "payments_intent_fingerprint_check",
      sql`${table.intentFingerprint} IS NULL OR ${table.intentFingerprint} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "payments_reconciliation_claim_check",
      sql`(${table.reconciliationClaimId} IS NULL) = (${table.reconciliationClaimedAt} IS NULL)`,
    ),
    check(
      "payments_purpose_relation_check",
      sql`(${table.purpose} = 'CHALLENGE_PURCHASE' AND ${table.challengeCheckoutId} IS NOT NULL AND ${table.challengeResetOrderId} IS NULL AND ${table.fundedResetId} IS NULL AND ${table.billingObligationId} IS NULL) OR (${table.purpose} = 'CHALLENGE_RESET' AND ${table.challengeCheckoutId} IS NULL AND ${table.challengeResetOrderId} IS NOT NULL AND ${table.fundedResetId} IS NULL AND ${table.billingObligationId} IS NULL) OR (${table.purpose} = 'FUNDED_RESET' AND ${table.challengeCheckoutId} IS NULL AND ${table.challengeResetOrderId} IS NULL AND ${table.fundedResetId} IS NOT NULL AND ${table.billingObligationId} IS NULL) OR (${table.purpose} = 'SUBSCRIPTION_PURCHASE' AND ${table.challengeCheckoutId} IS NOT NULL AND ${table.billingObligationId} IS NOT NULL AND ${table.challengeResetOrderId} IS NULL AND ${table.fundedResetId} IS NULL) OR (${table.purpose} IN ('SUBSCRIPTION_RENEWAL','FUNDED_UNLOCK','FUNDED_ACTIVATION') AND ${table.challengeCheckoutId} IS NULL AND ${table.billingObligationId} IS NOT NULL AND ${table.challengeResetOrderId} IS NULL AND ${table.fundedResetId} IS NULL)`,
    ),
  ],
);

export type Payment = typeof payments.$inferSelect;
export type NewPayment = typeof payments.$inferInsert;
