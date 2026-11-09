import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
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
import { ledgerTransactions } from "../ledger/ledger-transactions.js";
import { affiliateProfiles } from "./affiliate-profiles.js";

export const AFFILIATE_WITHDRAWAL_STATUSES = [
  "REQUESTED",
  "APPROVED",
  "REJECTED",
  "PAYMENT_UNKNOWN",
  "PAID",
] as const;
export const AFFILIATE_WITHDRAWAL_ATTEMPT_OUTCOMES = [
  "SENT_UNCONFIRMED",
  "CONFIRMED",
  "NOT_SENT_PROVEN",
] as const;
export type AffiliateWithdrawalStatus = (typeof AFFILIATE_WITHDRAWAL_STATUSES)[number];
export type AffiliateWithdrawalAttemptOutcome =
  (typeof AFFILIATE_WITHDRAWAL_ATTEMPT_OUTCOMES)[number];

/** Migration 0063 (D7): affiliate withdrawal request/reserve/record. Minimum 100.00000000 inclusive. No code sends funds. */
export const affiliateWithdrawalRequests = pgTable(
  "affiliate_withdrawal_requests",
  {
    id: uuid("id").primaryKey(),
    affiliateId: uuid("affiliate_id")
      .notNull()
      .references(() => affiliateProfiles.id),
    amount: numeric("amount", { precision: 24, scale: 8, mode: "string" }).notNull(),
    status: text("status").$type<AffiliateWithdrawalStatus>().notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    requestFingerprint: text("request_fingerprint").notNull(),
    destinationNetwork: text("destination_network").notNull(),
    destinationAsset: text("destination_asset").notNull(),
    walletAddressEncrypted: text("wallet_address_encrypted").notNull(),
    walletNormalizedHash: text("wallet_normalized_hash").notNull(),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decidedByAdminId: uuid("decided_by_admin_id").references(() => adminIdentities.id),
    decisionReason: text("decision_reason"),
    settledAt: timestamp("settled_at", { withTimezone: true }),
    settlementReference: text("settlement_reference").unique(),
    ledgerTransactionId: uuid("ledger_transaction_id")
      .unique()
      .references(() => ledgerTransactions.id),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (t) => [
    unique("affiliate_withdrawal_requests_key_unique").on(t.affiliateId, t.idempotencyKey),
    index("affiliate_withdrawal_requests_status_idx").on(t.status, t.requestedAt),
    check(
      "affiliate_withdrawal_requests_amount_check",
      sql`${t.amount} >= 100 AND ${t.amount} <> 'NaN'::numeric AND ${t.version} >= 0`,
    ),
    check(
      "affiliate_withdrawal_requests_status_check",
      sql`${t.status} IN ('REQUESTED', 'APPROVED', 'REJECTED', 'PAYMENT_UNKNOWN', 'PAID') AND ${t.requestFingerprint} ~ '^[0-9a-f]{64}$' AND ((${t.status} = 'REQUESTED') = (${t.decidedAt} IS NULL)) AND ((${t.status} = 'REJECTED') <= (${t.decisionReason} IS NOT NULL)) AND ((${t.status} = 'PAID') = (${t.settledAt} IS NOT NULL AND ${t.settlementReference} IS NOT NULL AND ${t.ledgerTransactionId} IS NOT NULL))`,
    ),
  ],
);

export const affiliateWithdrawalAttempts = pgTable(
  "affiliate_withdrawal_attempts",
  {
    id: uuid("id").primaryKey(),
    withdrawalId: uuid("withdrawal_id")
      .notNull()
      .references(() => affiliateWithdrawalRequests.id),
    attemptNumber: integer("attempt_number").notNull(),
    outcome: text("outcome").$type<AffiliateWithdrawalAttemptOutcome>().notNull(),
    providerReference: text("provider_reference"),
    evidenceFingerprint: text("evidence_fingerprint").notNull(),
    recordedByAdminId: uuid("recorded_by_admin_id")
      .notNull()
      .references(() => adminIdentities.id),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull(),
    safeNote: text("safe_note"),
  },
  (t) => [
    unique("affiliate_withdrawal_attempts_unique").on(t.withdrawalId, t.attemptNumber),
    uniqueIndex("affiliate_withdrawal_attempts_provider_reference_unique")
      .on(t.providerReference)
      .where(sql`${t.providerReference} IS NOT NULL`),
    check(
      "affiliate_withdrawal_attempts_check",
      sql`${t.attemptNumber} >= 1 AND ${t.outcome} IN ('SENT_UNCONFIRMED', 'CONFIRMED', 'NOT_SENT_PROVEN') AND ${t.evidenceFingerprint} ~ '^[0-9a-f]{64}$'`,
    ),
  ],
);

export type AffiliateWithdrawalRequest = typeof affiliateWithdrawalRequests.$inferSelect;
export type NewAffiliateWithdrawalRequest = typeof affiliateWithdrawalRequests.$inferInsert;
export type AffiliateWithdrawalAttempt = typeof affiliateWithdrawalAttempts.$inferSelect;
export type NewAffiliateWithdrawalAttempt = typeof affiliateWithdrawalAttempts.$inferInsert;
