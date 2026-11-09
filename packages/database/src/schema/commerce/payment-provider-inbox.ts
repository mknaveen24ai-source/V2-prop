import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { payments } from "./payments.js";

export const PAYMENT_INBOX_PROVIDERS = ["NOWPAYMENTS", "MOCK"] as const;
export const PAYMENT_INBOX_STATES = [
  "PENDING",
  "PROCESSING",
  "COMPLETED",
  "UNBOUND",
  "FAILED_REVIEW",
] as const;
/** NP-R1: the matched IPN canonicalization profile stored on the inbox row (NOWPAYMENTS rows only). */
export const PAYMENT_INBOX_SIGNATURE_PROFILES = [
  "SORTED_RECURSIVE_JS_NUMBERS",
  "SORTED_RECURSIVE_RAW_TOKENS",
  "SORTED_TOP_LEVEL_JS_NUMBERS",
] as const;

export type PaymentInboxProvider = (typeof PAYMENT_INBOX_PROVIDERS)[number];
export type PaymentInboxState = (typeof PAYMENT_INBOX_STATES)[number];
export type PaymentInboxSignatureProfile = (typeof PAYMENT_INBOX_SIGNATURE_PROFILES)[number];

export const paymentProviderInbox = pgTable(
  "payment_provider_inbox",
  {
    id: uuid("id").primaryKey(),
    provider: text("provider").$type<PaymentInboxProvider>().notNull(),
    rawBodySha256: text("raw_body_sha256").notNull(),
    financialIdentity: text("financial_identity").notNull(),
    signatureProfile: text("signature_profile").$type<PaymentInboxSignatureProfile>(),
    providerPaymentId: text("provider_payment_id").notNull(),
    providerOrderId: text("provider_order_id"),
    paymentId: uuid("payment_id").references(() => payments.id, {
      onDelete: "no action",
      onUpdate: "no action",
    }),
    providerStatus: text("provider_status"),
    evidence: jsonb("evidence").notNull(),
    bodyBytes: integer("body_bytes").notNull(),
    state: text("state").$type<PaymentInboxState>().default("PENDING").notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true })
      .default(sql`clock_timestamp()`)
      .notNull(),
    dueAt: timestamp("due_at", { withTimezone: true })
      .default(sql`clock_timestamp()`)
      .notNull(),
    consecutiveFailures: integer("consecutive_failures").default(0).notNull(),
    lastErrorCode: text("last_error_code"),
    claimId: uuid("claim_id"),
    claimGeneration: bigint("claim_generation", { mode: "number" }).default(0).notNull(),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    completion: text("completion"),
  },
  (table) => [
    unique("payment_provider_inbox_raw_body_unique").on(table.provider, table.rawBodySha256),
    unique("payment_provider_inbox_financial_identity_unique").on(
      table.provider,
      table.financialIdentity,
    ),
    index("payment_provider_inbox_state_due_idx").on(table.state, table.dueAt),
    index("payment_provider_inbox_provider_payment_idx").on(
      table.provider,
      table.providerPaymentId,
    ),
    index("payment_provider_inbox_payment_idx")
      .on(table.paymentId)
      .where(sql`${table.paymentId} IS NOT NULL`),
    check(
      "payment_provider_inbox_provider_check",
      sql`${table.provider} IN ('NOWPAYMENTS', 'MOCK')`,
    ),
    check(
      "payment_provider_inbox_state_check",
      sql`${table.state} IN ('PENDING', 'PROCESSING', 'COMPLETED', 'UNBOUND', 'FAILED_REVIEW')`,
    ),
    check(
      "payment_provider_inbox_raw_body_sha256_check",
      sql`${table.rawBodySha256} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "payment_provider_inbox_financial_identity_check",
      sql`${table.financialIdentity} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "payment_provider_inbox_signature_profile_check",
      sql`(${table.provider} = 'NOWPAYMENTS' AND ${table.signatureProfile} IS NOT NULL AND ${table.signatureProfile} IN ('SORTED_RECURSIVE_JS_NUMBERS', 'SORTED_RECURSIVE_RAW_TOKENS', 'SORTED_TOP_LEVEL_JS_NUMBERS')) OR (${table.provider} = 'MOCK' AND ${table.signatureProfile} IS NULL)`,
    ),
    check(
      "payment_provider_inbox_evidence_check",
      sql`jsonb_typeof(${table.evidence}) = 'object' AND octet_length(${table.evidence}::text) < 16384`,
    ),
    check(
      "payment_provider_inbox_body_bytes_check",
      sql`${table.bodyBytes} >= 0 AND ${table.bodyBytes} <= 65536`,
    ),
    check(
      "payment_provider_inbox_consecutive_failures_check",
      sql`${table.consecutiveFailures} >= 0`,
    ),
    check("payment_provider_inbox_claim_generation_check", sql`${table.claimGeneration} >= 0`),
    check(
      "payment_provider_inbox_claim_check",
      sql`(${table.claimId} IS NULL) = (${table.claimedAt} IS NULL)`,
    ),
  ],
);

export type PaymentProviderInboxRow = typeof paymentProviderInbox.$inferSelect;
export type NewPaymentProviderInboxRow = typeof paymentProviderInbox.$inferInsert;
