import { decimalFromString } from "@propfirm/shared/decimal";
import type { PaymentTargetStatus } from "./payment-policy.js";

/**
 * NOWPayments settlement evidence policy (design section 8, NP-R1..R3). Pure and fail closed:
 * unknown status, missing field, ambiguous identity or unproven amount is held review, never
 * coverage or commission. The IPN is only a trigger; every input here is authenticated provider
 * retrieval (`GET /v1/payment/{id}`) plus rows this system already stored.
 *
 * Decision order, first match wins (reason codes are stable and shown in Admin):
 *  1. order identity   2. invoice binding   3. USD price   4. asset and network
 *  5. single payment   6. status map        7. independent full-amount proof
 * Rule 8 (invoice validity against the earliest authenticated funds observation, never an IPN
 * body or provider date) is the unchanged rolling binder gate,
 * and rule 9 (eligibility, KYC, capacity, policy blocks) is the locked settlement pipeline.
 */

export interface NowPaymentsAllowedCoin {
  /** Exact lower-case provider coin code, for example `usdttrc20`. */
  readonly code: string;
  readonly asset: string;
  /** Local network enum, for example `TRON_TRC20`. */
  readonly network: string;
}

export interface NowPaymentsPolicyPayment {
  readonly publicPaymentId: string;
  /** Exact USD price of the obligation or checkout (the order total, never a converted figure). */
  readonly expectedUsdAmount: string;
  readonly currency: string;
  /** `payments.provider_reference`: the bound hosted invoice id, or null when none is proven. */
  readonly boundInvoiceId: string | null;
  readonly currentStatus: string;
  /** Rolling billing obligation payments leave lateness to the binder gate. */
  readonly hasBillingObligation: boolean;
}

export interface NowPaymentsPolicyEvidence {
  readonly providerPaymentId: string;
  readonly providerInvoiceId: string | null;
  readonly parentPaymentId: string | null;
  readonly originType: string | null;
  readonly orderId: string;
  /** Raw provider status. */
  readonly status: string;
  readonly priceAmount: string;
  readonly priceCurrency: string;
  readonly payCurrency: string;
  readonly network: string | null;
  readonly payAmount: string;
  readonly actuallyPaid: string;
  readonly actuallyPaidAtFiat: string | null;
  /** Immutable required quantity captured at the first authenticated observation, or null. */
  readonly requiredCryptoAmountFirstSeen: string | null;
}

export interface NowPaymentsSiblingEvidence {
  readonly providerPaymentId: string;
  readonly status: string;
  readonly actuallyPaid: string | null;
}

/** How rule 2 may be proven when the status endpoint does not return the invoice id. */
export type InvoiceMembershipProof = "MEMBER" | "NOT_MEMBER" | "UNAVAILABLE";

export interface NowPaymentsPolicyInput {
  readonly payment: NowPaymentsPolicyPayment;
  readonly evidence: NowPaymentsPolicyEvidence;
  readonly allowlist: readonly NowPaymentsAllowedCoin[];
  /** Other provider payments already stored or listed under this payment's invoice. */
  readonly siblings: readonly NowPaymentsSiblingEvidence[];
  readonly invoiceMembership: InvoiceMembershipProof;
}

export type NowPaymentsDecisionKind = "PENDING" | "CONFIRMED" | "CLOSED" | "REVIEW";

export interface NowPaymentsDecision {
  readonly kind: NowPaymentsDecisionKind;
  readonly targetStatus: PaymentTargetStatus;
  /** Stable review reason (REVIEW) or null. */
  readonly reason: string | null;
  /** Funds were received, so a closed local status may still move into review. */
  readonly authoritativeLateSettlement: boolean;
  /** The ordered rule that produced the decision (1-7), for evidence and tests. */
  readonly rule: number;
}

export const NOWPAYMENTS_REVIEW_REASONS = Object.freeze([
  "WRONG_ORDER_ID",
  "WRONG_INVOICE",
  "INVOICE_BINDING_UNPROVEN",
  "WRONG_CURRENCY",
  "WRONG_USD_AMOUNT",
  "INVALID_AMOUNT",
  "ASSET_NOT_APPROVED",
  "MULTI_PAYMENT",
  "UNDERPAID",
  "FULL_AMOUNT_UNPROVEN",
  "RECEIVED_BUT_NOT_SETTLEABLE",
  "PROVIDER_REFUNDED",
  "STATUS_UNKNOWN",
  "LATE_PAYMENT",
] as const);

export type NowPaymentsReviewReason = (typeof NOWPAYMENTS_REVIEW_REASONS)[number];

/**
 * Provider network text to the local enum. The status endpoint's network format is UNVERIFIED, so
 * a present network must normalize to one of these aliases for the matched coin's local network;
 * anything else is held (fail closed), and deployment verification pins the real values.
 */
const NETWORK_ALIASES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  BITCOIN_MAINNET: ["btc", "bitcoin", "bitcoinmainnet", "mainnet"],
  TRON_TRC20: ["trx", "trc20", "tron", "trontrc20"],
  POLYGON_POS: ["matic", "pol", "polygon", "polygonpos"],
  BSC_BEP20: ["bsc", "bep20", "bscbep20", "bnbbsc", "bnb"],
});

function normalizeToken(value: string): string {
  return value.toLowerCase().replaceAll(/[^a-z0-9]/g, "");
}

export function normalizeNowPaymentsStatus(status: string): string {
  return status.trim().toLowerCase().replaceAll("_", " ");
}

function review(rule: number, reason: string, funds: boolean): NowPaymentsDecision {
  return Object.freeze({
    kind: "REVIEW",
    targetStatus: "MISMATCH_REVIEW",
    reason,
    authoritativeLateSettlement: funds,
    rule,
  });
}

/**
 * NP-FIX M3: the local status a known NON-FINAL provider status maps to, or null when the status is
 * final, partial, refunded or unknown. A zero-fund observation of a non-final status is never
 * enough to enter the sticky review state: nothing can have been paid yet.
 */
function nonFinalTarget(status: string): PaymentTargetStatus | null {
  switch (status) {
    case "waiting":
      return "AWAITING_PAYMENT";
    case "confirming":
      return "DETECTED";
    case "confirmed":
    case "sending":
      return "CONFIRMING";
    default:
      return null;
  }
}

function decimalOrNull(value: string | null) {
  if (value === null) return null;
  try {
    return decimalFromString(value);
  } catch {
    return null;
  }
}

/** True when the string is a positive exact decimal; throws away invalid text as `false`. */
function positive(value: string | null): boolean {
  const parsed = decimalOrNull(value);
  return parsed !== null && parsed.greaterThan(0);
}

function matchedCoin(
  evidence: NowPaymentsPolicyEvidence,
  allowlist: readonly NowPaymentsAllowedCoin[],
): NowPaymentsAllowedCoin | null {
  const code = evidence.payCurrency.trim().toLowerCase();
  const coin = allowlist.find((entry) => entry.code === code);
  if (coin === undefined) return null;
  if (evidence.network !== null) {
    const network = normalizeToken(evidence.network);
    const accepted = new Set([code, ...(NETWORK_ALIASES[coin.network] ?? [])]);
    if (!accepted.has(network)) return null;
  }
  return coin;
}

/** A sibling blocks settlement only when it carries funds or may still collect them. */
function blockingSibling(sibling: NowPaymentsSiblingEvidence): boolean {
  const status = normalizeNowPaymentsStatus(sibling.status);
  if (positive(sibling.actuallyPaid)) return true;
  if (sibling.actuallyPaid !== null && decimalOrNull(sibling.actuallyPaid) === null) return true;
  return status !== "expired" && status !== "failed";
}

export function nowPaymentsSettlementDecision(input: NowPaymentsPolicyInput): NowPaymentsDecision {
  const { payment, evidence } = input;
  const funds = positive(evidence.actuallyPaid);
  const status = normalizeNowPaymentsStatus(evidence.status);
  const earlyTarget = funds ? null : nonFinalTarget(status);
  /**
   * Rules 1-5 (identity, binding, price, asset, single payment). With funds, or with a final or
   * unknown status, a hit is a review. A zero-fund non-final observation (typically the first
   * `waiting`, or a status payload that cannot yet prove the invoice) is "not yet provable": the
   * reason is recorded on the decision, the payment stays pending and keeps being polled, and the
   * same rules re-run, with funds, on the observation that could actually confirm.
   */
  const gate = (rule: number, reason: string): NowPaymentsDecision =>
    earlyTarget === null
      ? review(rule, reason, funds)
      : Object.freeze({
          kind: "PENDING",
          targetStatus: earlyTarget,
          reason,
          authoritativeLateSettlement: false,
          rule,
        });

  // 1. The provider payment must carry this local intent's public id.
  if (evidence.orderId !== payment.publicPaymentId) return gate(1, "WRONG_ORDER_ID");

  // 2. The provider payment must belong to the bound hosted invoice.
  // No bound invoice means the intent is CREATED or CREATE_UNKNOWN: an operator must bind it, so
  // this stays a review even without funds (a pending status here would hide the unknown create).
  if (payment.boundInvoiceId === null) return review(2, "INVOICE_BINDING_UNPROVEN", funds);
  if (evidence.providerInvoiceId !== null) {
    if (evidence.providerInvoiceId !== payment.boundInvoiceId) {
      return gate(2, "WRONG_INVOICE");
    }
  } else if (input.invoiceMembership !== "MEMBER") {
    return gate(2, "INVOICE_BINDING_UNPROVEN");
  }

  // 3. The original USD price, by exact decimal equality (never an outcome amount).
  if (evidence.priceCurrency.trim().toLowerCase() !== payment.currency.trim().toLowerCase()) {
    return gate(3, "WRONG_CURRENCY");
  }
  const price = decimalOrNull(evidence.priceAmount);
  const expected = decimalOrNull(payment.expectedUsdAmount);
  if (price === null || expected === null) return gate(3, "INVALID_AMOUNT");
  if (!price.equals(expected)) return gate(3, "WRONG_USD_AMOUNT");

  // 4. Only an exact configured coin (and network when the provider reports one).
  if (matchedCoin(evidence, input.allowlist) === null) {
    return gate(4, "ASSET_NOT_APPROVED");
  }

  // 5. One payment per invoice: a parent, a repeated deposit or a funded sibling is never summed.
  if (
    evidence.parentPaymentId !== null ||
    (evidence.originType !== null && evidence.originType.trim().toLowerCase() === "repeated") ||
    input.siblings.some(
      (sibling) =>
        sibling.providerPaymentId !== evidence.providerPaymentId && blockingSibling(sibling),
    )
  ) {
    return gate(5, "MULTI_PAYMENT");
  }

  // 6. Status map. Anything unknown fails closed.
  switch (status) {
    case "waiting":
      return pending("AWAITING_PAYMENT");
    case "confirming":
      return pending("DETECTED");
    case "confirmed":
    case "sending":
      return pending("CONFIRMING");
    case "partially paid":
      return review(6, "UNDERPAID", funds);
    case "failed":
    case "expired":
      return funds
        ? review(6, "RECEIVED_BUT_NOT_SETTLEABLE", true)
        : Object.freeze({
            kind: "CLOSED",
            targetStatus: status === "failed" ? "FAILED" : "EXPIRED",
            reason: null,
            authoritativeLateSettlement: false,
            rule: 6,
          });
    case "refunded":
      return review(6, "PROVIDER_REFUNDED", funds);
    case "finished":
      break;
    default:
      return review(6, "STATUS_UNKNOWN", funds);
  }

  // 7. Full-amount proof independent of the provider status (finished can mean underpaid).
  const first = decimalOrNull(evidence.requiredCryptoAmountFirstSeen);
  const latest = decimalOrNull(evidence.payAmount);
  const paid = decimalOrNull(evidence.actuallyPaid);
  if (
    first === null ||
    latest === null ||
    paid === null ||
    !first.greaterThan(0) ||
    paid.lessThan(first) ||
    paid.lessThan(latest)
  ) {
    return review(7, "FULL_AMOUNT_UNPROVEN", funds);
  }
  if (evidence.actuallyPaidAtFiat !== null) {
    const fiat = decimalOrNull(evidence.actuallyPaidAtFiat);
    if (fiat === null || fiat.lessThan(expected)) return review(7, "FULL_AMOUNT_UNPROVEN", true);
  }

  // A closed standalone checkout cannot confirm silently; rolling obligations leave lateness to
  // the binder's independent invoice-validity gate.
  if (
    !payment.hasBillingObligation &&
    (payment.currentStatus === "EXPIRED" || payment.currentStatus === "FAILED")
  ) {
    return review(7, "LATE_PAYMENT", true);
  }
  return Object.freeze({
    kind: "CONFIRMED",
    targetStatus: "CONFIRMED",
    reason: null,
    authoritativeLateSettlement: payment.hasBillingObligation,
    rule: 7,
  });
}

function pending(targetStatus: PaymentTargetStatus): NowPaymentsDecision {
  return Object.freeze({
    kind: "PENDING",
    targetStatus,
    reason: null,
    authoritativeLateSettlement: false,
    rule: 6,
  });
}
