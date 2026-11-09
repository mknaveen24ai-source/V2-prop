import type { PaymentInvoice, PaymentProviderId } from "@propfirm/providers";
import { decimalFromString } from "@propfirm/shared/decimal";
import { commerceError } from "./commerce-domain.js";
import type { NowPaymentsAllowedCoin } from "./nowpayments-policy.js";

export type PaymentTargetStatus =
  | "AWAITING_PAYMENT"
  | "DETECTED"
  | "CONFIRMING"
  | "CONFIRMED"
  | "MISMATCH_REVIEW"
  | "EXPIRED"
  | "FAILED";

export interface PaymentPolicy {
  readonly sourceCurrency: "USD";
  /** The active provider id written to every new payment row (never a hard-coded literal). */
  readonly providerId: PaymentProviderId;
  /** Exact accepted coin allowlist (`NOWPAYMENTS_PAY_CURRENCIES`); empty refuses creation. */
  readonly acceptedCoins: readonly NowPaymentsAllowedCoin[];
  /** Local checkout TTL (`NOWPAYMENTS_CHECKOUT_TTL_MINUTES`). */
  readonly checkoutTtlMinutes: number;
  /** New-invoice gate only; ingestion and reconciliation never depend on it. */
  readonly createEnabled: boolean;
  /** Re-poll spacing of a pending payment (`PAYMENT_RECONCILIATION_PENDING_POLL_SECONDS`). */
  readonly pendingPollSeconds: number;
  /** How long past the checkout deadline an unpaid payment keeps being polled. */
  readonly lateWatchSeconds: number;
}

const progress = new Map<string, number>([
  ["CREATED", 0],
  ["CREATE_UNKNOWN", 0],
  ["AWAITING_PAYMENT", 1],
  ["DETECTED", 2],
  ["CONFIRMING", 3],
  ["CONFIRMED", 4],
]);

export function nextPaymentStatus(
  current: string,
  target: PaymentTargetStatus,
  authoritativeLateSettlement = false,
): string {
  if (
    (current === "EXPIRED" || current === "FAILED") &&
    target === "MISMATCH_REVIEW" &&
    authoritativeLateSettlement
  ) {
    return "MISMATCH_REVIEW";
  }
  if (
    current === "CONFIRMED" ||
    current === "MISMATCH_REVIEW" ||
    current === "MANUAL_REVIEW" ||
    current === "EXPIRED" ||
    current === "FAILED" ||
    current === "REFUNDED"
  ) {
    return current;
  }
  if (target === "MISMATCH_REVIEW" || target === "EXPIRED" || target === "FAILED") {
    return target;
  }
  const currentRank = progress.get(current);
  const targetRank = progress.get(target);
  if (currentRank === undefined || targetRank === undefined) {
    throw commerceError("PAYMENT_STATE_INVALID", "Payment state transition is invalid");
  }
  return targetRank > currentRank ? target : current;
}

export function invoiceBindingMismatch(
  input: {
    readonly publicPaymentId: string;
    readonly expectedUsdAmount: string;
    readonly currency: string;
  },
  invoice: PaymentInvoice,
): string | null {
  if (invoice.orderId !== input.publicPaymentId) return "WRONG_ORDER_ID";
  if (invoice.currency !== input.currency) return "WRONG_CURRENCY";
  if (invoice.amount === null) return "MISSING_USD_AMOUNT";
  try {
    if (!decimalFromString(invoice.amount).equals(decimalFromString(input.expectedUsdAmount))) {
      return "WRONG_USD_AMOUNT";
    }
  } catch {
    return "INVALID_USD_AMOUNT";
  }
  return null;
}
