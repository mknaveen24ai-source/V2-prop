import { z } from "zod";
import { isoInstantSchema } from "../common/index.js";

/**
 * Incoming payment provider contracts (PV-ROLLING-MODEL-002, NOWPayments replaces Plisio; design sections 5
 * and 13, rulings NP-R1 and NP-R3). Vocabularies mirror the database CHECK constraints of migration 0067 and
 * the provider package unions; the parity tests pin every list.
 */

// ---------------------------------------------------------------------------------- vocabularies

/**
 * Every provider id a payment, invoice or review row may carry. `PLISIO` and `BTCPAY_SERVER` stay readable
 * (history); only `NOWPAYMENTS` and `MOCK` are accepted for new work.
 */
export const PAYMENT_PROVIDERS = ["PLISIO", "BTCPAY_SERVER", "NOWPAYMENTS", "MOCK"] as const;
export type PaymentProviderId = (typeof PAYMENT_PROVIDERS)[number];
/** Providers that may create new invoices and feed the provider inbox. */
export const ACTIVE_PAYMENT_PROVIDERS = ["NOWPAYMENTS", "MOCK"] as const;
export type ActivePaymentProviderId = (typeof ACTIVE_PAYMENT_PROVIDERS)[number];
/** `payment_provider_inbox_provider_check` and `payment_provider_invoices_provider_check` additions. */
export const PAYMENT_INBOX_PROVIDER_IDS = ["NOWPAYMENTS", "MOCK"] as const;
/** `payment_provider_invoices_provider_check` and `payment_reconciliation_attempts_provider_check`. */
export const PAYMENT_EVIDENCE_PROVIDERS = ["PLISIO", "NOWPAYMENTS", "MOCK"] as const;

/** `PAYMENT_NETWORKS` of the provider package; `NOWPAYMENTS_HOSTED` is written at invoice creation. */
export const PAYMENT_NETWORKS = [
  "PLISIO_HOSTED",
  "NOWPAYMENTS_HOSTED",
  "BITCOIN_MAINNET",
  "TRON_TRC20",
  "POLYGON_POS",
  "BSC_BEP20",
] as const;
export type PaymentNetworkId = (typeof PAYMENT_NETWORKS)[number];

/** `payments_status_check` (0030). */
export const PAYMENT_STATUS_IDS = [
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
export type PaymentStatusId = (typeof PAYMENT_STATUS_IDS)[number];

/** `payment_provider_inbox_state_check`. */
export const PAYMENT_INBOX_STATE_IDS = [
  "PENDING",
  "PROCESSING",
  "COMPLETED",
  "UNBOUND",
  "FAILED_REVIEW",
] as const;
export type PaymentInboxStateId = (typeof PAYMENT_INBOX_STATE_IDS)[number];

/** `payment_reconciliation_attempts_trigger_check` (0067 adds `INBOX`). */
export const PAYMENT_RECONCILIATION_TRIGGERS = [
  "CREATE_RECOVERY",
  "CALLBACK",
  "SCHEDULED",
  "ADMIN",
  "INBOX",
] as const;
export type PaymentReconciliationTrigger = (typeof PAYMENT_RECONCILIATION_TRIGGERS)[number];

/** NP-R1: IPN canonicalization profiles; every profile is tried unless one is pinned. */
export const NOWPAYMENTS_IPN_SIGNATURE_PROFILE_IDS = [
  "SORTED_RECURSIVE_JS_NUMBERS",
  "SORTED_RECURSIVE_RAW_TOKENS",
  "SORTED_TOP_LEVEL_JS_NUMBERS",
] as const;
export type NowPaymentsIpnSignatureProfileId =
  (typeof NOWPAYMENTS_IPN_SIGNATURE_PROFILE_IDS)[number];

/**
 * Payment review reason codes written to `payment_mismatch_reviews.reason` and `payments.manual_review_reason`.
 * The first group is the NOWPayments policy (design section 8); the second is the retained Plisio-era set that
 * history rows and the Admin filter still read.
 */
export const NOWPAYMENTS_REVIEW_REASON_CODES = [
  "UNDERPAID",
  "FULL_AMOUNT_UNPROVEN",
  "MULTI_PAYMENT",
  "ASSET_NOT_APPROVED",
  "INVOICE_BINDING_UNPROVEN",
  "INVOICE_VALIDITY_UNPROVEN",
  "RECEIVED_BUT_NOT_SETTLEABLE",
  "STATUS_UNKNOWN",
  "RECONCILIATION_FAILURES_EXHAUSTED",
] as const;
export const LEGACY_PAYMENT_REVIEW_REASON_CODES = [
  "LATE_PAYMENT",
  "LATE_OR_PARTIAL_PAYMENT",
  "CANCELLED_WITH_FUNDS",
  "AMOUNT_MISMATCH",
  "PROVIDER_ERROR_WITH_FUNDS",
  "UNSUPPORTED_PROVIDER_STATUS",
] as const;
export const PAYMENT_REVIEW_REASON_CODES = [
  ...NOWPAYMENTS_REVIEW_REASON_CODES,
  ...LEGACY_PAYMENT_REVIEW_REASON_CODES,
] as const;
export type PaymentReviewReasonCode = (typeof PAYMENT_REVIEW_REASON_CODES)[number];

/** Provider-neutral state of the merchant-coin preflight shown on health (design section 7). */
export const PAYMENT_MERCHANT_COIN_CHECK_STATES = [
  "NOT_APPLICABLE",
  "NOT_CHECKED",
  "MATCHED",
  "MISMATCH",
  "UNAVAILABLE",
] as const;
export type PaymentMerchantCoinCheckState = (typeof PAYMENT_MERCHANT_COIN_CHECK_STATES)[number];

// ---------------------------------------------------------------------------------- schemas

export const paymentProviderIdSchema = z.enum(PAYMENT_PROVIDERS);
export const activePaymentProviderIdSchema = z.enum(ACTIVE_PAYMENT_PROVIDERS);
export const paymentNetworkIdSchema = z.enum(PAYMENT_NETWORKS);
export const paymentReviewReasonCodeSchema = z.enum(PAYMENT_REVIEW_REASON_CODES);
export const paymentInboxStateIdSchema = z.enum(PAYMENT_INBOX_STATE_IDS);
export const nowPaymentsIpnSignatureProfileIdSchema = z.enum(NOWPAYMENTS_IPN_SIGNATURE_PROFILE_IDS);

const countStringSchema = z.string().regex(/^(0|[1-9]\d{0,17})$/);
const nullableSecondsSchema = countStringSchema.nullable();

/** Per-state inbox counts and the age of the oldest row still waiting (`PENDING` or `UNBOUND`). */
export const paymentInboxHealthSchema = z
  .object({
    pending: countStringSchema,
    processing: countStringSchema,
    completed: countStringSchema,
    unbound: countStringSchema,
    failedReview: countStringSchema,
    oldestWaitingAgeSeconds: nullableSecondsSchema,
  })
  .strict();
export type PaymentInboxHealth = z.infer<typeof paymentInboxHealthSchema>;

/**
 * NP-R1 signature profile health: `mode` is `ANY` when the optional pin is unset (every profile is tried;
 * this never blocks ingestion) or `PINNED` when exactly one profile is accepted. `acceptedByProfile` counts
 * verified inbox rows per matched profile.
 */
export const paymentIpnSignatureProfileHealthSchema = z
  .object({
    mode: z.enum(["ANY", "PINNED"]),
    pinned: nowPaymentsIpnSignatureProfileIdSchema.nullable(),
    acceptedByProfile: z
      .object({
        SORTED_RECURSIVE_JS_NUMBERS: countStringSchema,
        SORTED_RECURSIVE_RAW_TOKENS: countStringSchema,
        SORTED_TOP_LEVEL_JS_NUMBERS: countStringSchema,
      })
      .strict(),
  })
  .strict();
export type PaymentIpnSignatureProfileHealth = z.infer<
  typeof paymentIpnSignatureProfileHealthSchema
>;

/** Health payload of the `payment-provider` component (design section 13). */
export const paymentProviderHealthSchema = z
  .object({
    activeProvider: activePaymentProviderIdSchema,
    createEnabled: z.boolean(),
    configurationValid: z.boolean(),
    inbox: paymentInboxHealthSchema,
    ipnSignatureFailures24Hours: countStringSchema,
    ipnSignatureProfile: paymentIpnSignatureProfileHealthSchema,
    maxConsecutiveFailuresObserved: countStringSchema,
    lastSuccessfulProviderObservationAt: isoInstantSchema.nullable(),
    lastSuccessAgeSeconds: nullableSecondsSchema,
    merchantCoinCheck: z.enum(PAYMENT_MERCHANT_COIN_CHECK_STATES),
    openRetiredPlisioPaymentCount: countStringSchema,
  })
  .strict();
export type PaymentProviderHealth = z.infer<typeof paymentProviderHealthSchema>;
