import type { PaymentInvoice } from "@propfirm/providers";
import { decimalFromString } from "@propfirm/shared/decimal";
import { commerceError } from "./commerce-domain.js";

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
  readonly reconciliationStaleSeconds: number;
}

export interface PaymentSettlementDecision {
  readonly targetStatus: PaymentTargetStatus;
  readonly mismatchReason: string | null;
  readonly authoritativeLateSettlement: boolean;
}

const progress = new Map<string, number>([
  ["CREATED", 0],
  ["CREATE_UNKNOWN", 0],
  ["AWAITING_PAYMENT", 1],
  ["DETECTED", 2],
  ["CONFIRMING", 3],
  ["CONFIRMED", 4],
]);

export function normalizePlisioStatus(status: string): string {
  return status.trim().toLowerCase().replaceAll("_", " ");
}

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

export function plisioSettlementDecision(
  invoice: PaymentInvoice,
  currentStatus: string,
): PaymentSettlementDecision {
  const status = normalizePlisioStatus(invoice.status);
  const received = positiveAmount(invoice.receivedAmount);
  switch (status) {
    case "new":
      return {
        targetStatus: "AWAITING_PAYMENT",
        mismatchReason: null,
        authoritativeLateSettlement: false,
      };
    case "pending":
      return { targetStatus: "DETECTED", mismatchReason: null, authoritativeLateSettlement: false };
    case "pending internal":
      return {
        targetStatus: "CONFIRMING",
        mismatchReason: null,
        authoritativeLateSettlement: false,
      };
    case "completed":
      if (currentStatus === "EXPIRED" || currentStatus === "FAILED") {
        return {
          targetStatus: "MISMATCH_REVIEW",
          mismatchReason: "LATE_PAYMENT",
          authoritativeLateSettlement: true,
        };
      }
      return {
        targetStatus: "CONFIRMED",
        mismatchReason: null,
        authoritativeLateSettlement: false,
      };
    case "expired":
      return received
        ? {
            targetStatus: "MISMATCH_REVIEW",
            mismatchReason: "LATE_OR_PARTIAL_PAYMENT",
            authoritativeLateSettlement: true,
          }
        : { targetStatus: "EXPIRED", mismatchReason: null, authoritativeLateSettlement: false };
    case "cancelled":
      return received
        ? {
            targetStatus: "MISMATCH_REVIEW",
            mismatchReason: "CANCELLED_WITH_FUNDS",
            authoritativeLateSettlement: true,
          }
        : { targetStatus: "EXPIRED", mismatchReason: null, authoritativeLateSettlement: false };
    case "cancelled duplicate":
      return {
        targetStatus: "CONFIRMING",
        mismatchReason: null,
        authoritativeLateSettlement: false,
      };
    case "mismatch":
      return {
        targetStatus: "MISMATCH_REVIEW",
        mismatchReason: "AMOUNT_MISMATCH",
        authoritativeLateSettlement: received,
      };
    case "error":
      return received
        ? {
            targetStatus: "MISMATCH_REVIEW",
            mismatchReason: "PROVIDER_ERROR_WITH_FUNDS",
            authoritativeLateSettlement: true,
          }
        : { targetStatus: "FAILED", mismatchReason: null, authoritativeLateSettlement: false };
    default:
      return {
        targetStatus: "MISMATCH_REVIEW",
        mismatchReason: "UNSUPPORTED_PROVIDER_STATUS",
        authoritativeLateSettlement: received,
      };
  }
}

export function safeCryptoQuantity(value: string | null): string | null {
  if (value === null) return null;
  const match = /^(?:0|[1-9]\d*)(?:\.(\d+))?$/.exec(value);
  return match !== null && (match[1]?.length ?? 0) <= 18 ? value : null;
}

function positiveAmount(value: string | null): boolean {
  if (value === null) return false;
  try {
    return decimalFromString(value).greaterThan(0);
  } catch {
    throw commerceError("PAYMENT_PROVIDER_BAD_RESPONSE", "Plisio amount is invalid");
  }
}
