import { describe, expect, it } from "vitest";
import {
  ACTIVE_PAYMENT_PROVIDERS,
  LEGACY_PAYMENT_REVIEW_REASON_CODES,
  NOWPAYMENTS_IPN_SIGNATURE_PROFILE_IDS,
  NOWPAYMENTS_REVIEW_REASON_CODES,
  PAYMENT_EVIDENCE_PROVIDERS,
  PAYMENT_INBOX_PROVIDER_IDS,
  PAYMENT_INBOX_STATE_IDS,
  PAYMENT_NETWORKS,
  PAYMENT_PROVIDERS,
  PAYMENT_RECONCILIATION_TRIGGERS,
  PAYMENT_REVIEW_REASON_CODES,
  PAYMENT_STATUS_IDS,
  paymentIpnSignatureProfileHealthSchema,
  paymentProviderHealthSchema,
  paymentProviderIdSchema,
  paymentReviewReasonCodeSchema,
} from "./index.js";

const HEALTH = {
  activeProvider: "NOWPAYMENTS",
  createEnabled: false,
  configurationValid: true,
  inbox: {
    pending: "0",
    processing: "0",
    completed: "12",
    unbound: "1",
    failedReview: "0",
    oldestWaitingAgeSeconds: "42",
  },
  ipnSignatureFailures24Hours: "3",
  ipnSignatureProfile: {
    mode: "ANY",
    pinned: null,
    acceptedByProfile: {
      SORTED_RECURSIVE_JS_NUMBERS: "12",
      SORTED_RECURSIVE_RAW_TOKENS: "0",
      SORTED_TOP_LEVEL_JS_NUMBERS: "0",
    },
  },
  maxConsecutiveFailuresObserved: "2",
  lastSuccessfulProviderObservationAt: "2026-11-08T12:00:00.000Z",
  lastSuccessAgeSeconds: "5",
  merchantCoinCheck: "MATCHED",
  openRetiredPlisioPaymentCount: "0",
} as const;

describe("payment provider contract vocabularies", () => {
  it("keeps Plisio and BTCPay readable and adds NOWPayments and MOCK", () => {
    expect([...PAYMENT_PROVIDERS]).toEqual(["PLISIO", "BTCPAY_SERVER", "NOWPAYMENTS", "MOCK"]);
    expect([...ACTIVE_PAYMENT_PROVIDERS]).toEqual(["NOWPAYMENTS", "MOCK"]);
    expect([...PAYMENT_INBOX_PROVIDER_IDS]).toEqual(["NOWPAYMENTS", "MOCK"]);
    expect([...PAYMENT_EVIDENCE_PROVIDERS]).toEqual(["PLISIO", "NOWPAYMENTS", "MOCK"]);
    for (const active of ACTIVE_PAYMENT_PROVIDERS) expect(PAYMENT_PROVIDERS).toContain(active);
    expect(paymentProviderIdSchema.safeParse("NOWPAYMENTS").success).toBe(true);
    expect(paymentProviderIdSchema.safeParse("STRIPE").success).toBe(false);
  });

  it("pins the network, status, inbox state and reconciliation trigger lists to the database CHECKs", () => {
    expect([...PAYMENT_NETWORKS]).toEqual([
      "PLISIO_HOSTED",
      "NOWPAYMENTS_HOSTED",
      "BITCOIN_MAINNET",
      "TRON_TRC20",
      "POLYGON_POS",
      "BSC_BEP20",
    ]);
    expect([...PAYMENT_STATUS_IDS]).toEqual([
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
    ]);
    expect([...PAYMENT_INBOX_STATE_IDS]).toEqual([
      "PENDING",
      "PROCESSING",
      "COMPLETED",
      "UNBOUND",
      "FAILED_REVIEW",
    ]);
    expect([...PAYMENT_RECONCILIATION_TRIGGERS]).toEqual([
      "CREATE_RECOVERY",
      "CALLBACK",
      "SCHEDULED",
      "ADMIN",
      "INBOX",
    ]);
    expect([...NOWPAYMENTS_IPN_SIGNATURE_PROFILE_IDS]).toEqual([
      "SORTED_RECURSIVE_JS_NUMBERS",
      "SORTED_RECURSIVE_RAW_TOKENS",
      "SORTED_TOP_LEVEL_JS_NUMBERS",
    ]);
  });

  it("lists every NOWPayments review reason once next to the retained Plisio-era reasons", () => {
    expect([...NOWPAYMENTS_REVIEW_REASON_CODES]).toEqual([
      "UNDERPAID",
      "FULL_AMOUNT_UNPROVEN",
      "MULTI_PAYMENT",
      "ASSET_NOT_APPROVED",
      "INVOICE_BINDING_UNPROVEN",
      "INVOICE_VALIDITY_UNPROVEN",
      "RECEIVED_BUT_NOT_SETTLEABLE",
      "STATUS_UNKNOWN",
      "RECONCILIATION_FAILURES_EXHAUSTED",
    ]);
    expect([...LEGACY_PAYMENT_REVIEW_REASON_CODES]).toEqual([
      "LATE_PAYMENT",
      "LATE_OR_PARTIAL_PAYMENT",
      "CANCELLED_WITH_FUNDS",
      "AMOUNT_MISMATCH",
      "PROVIDER_ERROR_WITH_FUNDS",
      "UNSUPPORTED_PROVIDER_STATUS",
    ]);
    expect(new Set(PAYMENT_REVIEW_REASON_CODES).size).toBe(PAYMENT_REVIEW_REASON_CODES.length);
    expect(paymentReviewReasonCodeSchema.safeParse("FULL_AMOUNT_UNPROVEN").success).toBe(true);
    expect(paymentReviewReasonCodeSchema.safeParse("UNDERPAID_BY_A_LOT").success).toBe(false);
  });
});

describe("payment provider health contract", () => {
  it("accepts the NP-R1 health shape with counts as exact strings", () => {
    expect(paymentProviderHealthSchema.parse(HEALTH)).toEqual(HEALTH);
    const pinned = {
      ...HEALTH,
      ipnSignatureProfile: {
        ...HEALTH.ipnSignatureProfile,
        mode: "PINNED",
        pinned: "SORTED_RECURSIVE_RAW_TOKENS",
      },
    };
    expect(paymentProviderHealthSchema.safeParse(pinned).success).toBe(true);
    expect(
      paymentIpnSignatureProfileHealthSchema.safeParse(pinned.ipnSignatureProfile).success,
    ).toBe(true);
  });

  it("rejects numeric counts, unknown profiles, retired providers and extra keys", () => {
    const bad = (patch: Record<string, unknown>) =>
      paymentProviderHealthSchema.safeParse({ ...HEALTH, ...patch }).success;
    expect(bad({ ipnSignatureFailures24Hours: 3 })).toBe(false);
    expect(bad({ ipnSignatureFailures24Hours: "03" })).toBe(false);
    expect(bad({ activeProvider: "PLISIO" })).toBe(false);
    expect(bad({ merchantCoinCheck: "UNKNOWN" })).toBe(false);
    expect(bad({ extra: true })).toBe(false);
    expect(bad({ lastSuccessfulProviderObservationAt: "yesterday" })).toBe(false);
    expect(
      bad({
        ipnSignatureProfile: { ...HEALTH.ipnSignatureProfile, pinned: "SORTED_NONE" },
      }),
    ).toBe(false);
    expect(bad({ inbox: { ...HEALTH.inbox, oldestWaitingAgeSeconds: null } })).toBe(true);
    expect(bad({ inbox: { ...HEALTH.inbox, extra: "1" } })).toBe(false);
  });
});
