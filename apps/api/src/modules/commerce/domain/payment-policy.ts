import type {
  InvoicePaymentMethod,
  PaymentAsset,
  PaymentInvoice,
  PaymentNetwork,
} from "@propfirm/providers";
import { decimalFromString, decimalToString } from "@propfirm/shared/decimal";
import { commerceError } from "./commerce-domain.js";

export const BTCPAY_EVENT_TYPES = [
  "InvoiceCreated",
  "InvoiceReceivedPayment",
  "InvoiceProcessing",
  "InvoiceExpired",
  "InvoiceSettled",
  "InvoiceInvalid",
  "InvoicePaymentSettled",
] as const;

export type BtcPayEventType = (typeof BTCPAY_EVENT_TYPES)[number];
export type PaymentTargetStatus =
  | "AWAITING_PAYMENT"
  | "DETECTED"
  | "CONFIRMING"
  | "CONFIRMED"
  | "MISMATCH_REVIEW"
  | "EXPIRED"
  | "FAILED";

export interface PaymentNetworkPolicy {
  readonly expectedStoreId: string;
  readonly enabledNetworks: readonly string[];
  readonly paymentMethodIds: Readonly<Record<string, string | null | undefined>>;
}

export interface PaymentSettlementAuthority {
  readonly targetStatus: "CONFIRMED" | "MISMATCH_REVIEW";
  readonly reason: string | null;
  readonly expectedAssetQuantity: string | null;
  readonly receivedAssetQuantity: string | null;
  readonly paymentMethodId: string | null;
}

export function settlementEvidenceMismatch(event: {
  readonly manuallyMarked: boolean | undefined;
  readonly overPaid: boolean | undefined;
}): string | null {
  if (event.manuallyMarked === true) return "MANUAL_SETTLEMENT";
  if (event.overPaid === true) return "OVERPAYMENT";
  if (event.manuallyMarked !== false || event.overPaid !== false) {
    return "SETTLEMENT_EVIDENCE_MISSING";
  }
  return null;
}

function networkKey(asset: PaymentAsset, network: PaymentNetwork): string {
  return `${asset}:${network}`;
}

export function providerPaymentMethodFor(
  policy: PaymentNetworkPolicy,
  asset: PaymentAsset,
  network: PaymentNetwork,
): string {
  const key = networkKey(asset, network);
  if (!policy.enabledNetworks.includes(key)) {
    throw commerceError("PAYMENT_METHOD_UNAVAILABLE", "Payment network is disabled");
  }
  const method = policy.paymentMethodIds[key];
  if (method === undefined || method === null || method.length === 0) {
    throw commerceError("PAYMENT_METHOD_UNAVAILABLE", "Payment method is unavailable");
  }
  return method;
}

export function targetStatusForBtcPayEvent(type: string): PaymentTargetStatus {
  switch (type) {
    case "InvoiceCreated":
      return "AWAITING_PAYMENT";
    case "InvoiceReceivedPayment":
      return "DETECTED";
    case "InvoiceProcessing":
    case "InvoicePaymentSettled":
      return "CONFIRMING";
    case "InvoiceSettled":
      return "CONFIRMED";
    case "InvoiceExpired":
      return "EXPIRED";
    case "InvoiceInvalid":
      return "FAILED";
    default:
      throw commerceError("PAYMENT_EVENT_UNSUPPORTED", "BTCPay event type is unsupported");
  }
}

const progress = new Map<string, number>([
  ["CREATED", 0],
  ["AWAITING_PAYMENT", 1],
  ["DETECTED", 2],
  ["CONFIRMING", 3],
  ["CONFIRMED", 4],
]);

export function nextPaymentStatus(current: string, target: PaymentTargetStatus): string {
  if (
    current === "CONFIRMED" ||
    current === "MISMATCH_REVIEW" ||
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
  expectedStoreId: string,
): string | null {
  if (invoice.storeId !== expectedStoreId) return "WRONG_STORE";
  if (invoice.orderId !== input.publicPaymentId) return "WRONG_ORDER_ID";
  if (invoice.currency !== input.currency) return "WRONG_CURRENCY";
  try {
    if (!decimalFromString(invoice.amount).equals(decimalFromString(input.expectedUsdAmount))) {
      return "WRONG_USD_AMOUNT";
    }
  } catch {
    return "INVALID_USD_AMOUNT";
  }
  return null;
}

function safeQuantity(value: string): string | null {
  const match = /^(?:0|[1-9]\d*)(?:\.(\d+))?$/.exec(value);
  return match !== null && (match[1]?.length ?? 0) <= 8 ? value : null;
}

export function settlementAuthority(
  invoice: PaymentInvoice,
  methods: readonly InvoicePaymentMethod[],
  expectedPaymentMethodId: string,
): PaymentSettlementAuthority {
  if (invoice.manuallyMarked === true) {
    return {
      targetStatus: "MISMATCH_REVIEW",
      reason: "MANUAL_SETTLEMENT",
      expectedAssetQuantity: null,
      receivedAssetQuantity: null,
      paymentMethodId: null,
    };
  }
  if (invoice.status !== "Settled") {
    if (invoice.status === "Expired" || invoice.status === "Invalid") {
      return {
        targetStatus: "MISMATCH_REVIEW",
        reason: `AUTHORITATIVE_${invoice.status.toUpperCase()}`,
        expectedAssetQuantity: null,
        receivedAssetQuantity: null,
        paymentMethodId: null,
      };
    }
    throw commerceError(
      "PAYMENT_SETTLEMENT_NOT_AUTHORITATIVE",
      "Authoritative BTCPay invoice is not Settled",
    );
  }
  if (invoice.additionalStatus === "PaidOver") {
    return {
      targetStatus: "MISMATCH_REVIEW",
      reason: "OVERPAYMENT",
      expectedAssetQuantity: null,
      receivedAssetQuantity: null,
      paymentMethodId: null,
    };
  }
  if (invoice.additionalStatus !== null && invoice.additionalStatus !== "None") {
    return {
      targetStatus: "MISMATCH_REVIEW",
      reason: "INCOMPATIBLE_ADDITIONAL_STATUS",
      expectedAssetQuantity: null,
      receivedAssetQuantity: null,
      paymentMethodId: null,
    };
  }

  let paidMethod: InvoicePaymentMethod | undefined;
  for (const method of methods) {
    if (method.paid === null) continue;
    let paid;
    try {
      paid = decimalFromString(method.paid);
    } catch {
      throw commerceError("PAYMENT_PROVIDER_BAD_RESPONSE", "BTCPay paid amount is invalid");
    }
    if (!paid.greaterThan(0)) continue;
    if (paidMethod !== undefined) {
      return {
        targetStatus: "MISMATCH_REVIEW",
        reason: "MULTIPLE_PAYMENT_METHODS_RECEIVED",
        expectedAssetQuantity: null,
        receivedAssetQuantity: null,
        paymentMethodId: null,
      };
    }
    paidMethod = method;
  }
  if (paidMethod === undefined || paidMethod.due === null || paidMethod.paid === null) {
    throw commerceError(
      "PAYMENT_SETTLEMENT_EVIDENCE_UNAVAILABLE",
      "BTCPay settlement payment-method evidence is unavailable",
    );
  }
  let due;
  let paid;
  try {
    due = decimalFromString(paidMethod.due);
    paid = decimalFromString(paidMethod.paid);
  } catch {
    throw commerceError("PAYMENT_PROVIDER_BAD_RESPONSE", "BTCPay settlement amount is invalid");
  }
  const expected = decimalToString(paid.plus(due));
  const quantities = {
    expectedAssetQuantity: safeQuantity(expected),
    receivedAssetQuantity: safeQuantity(paidMethod.paid),
    paymentMethodId: paidMethod.paymentMethodId,
  };
  if (paidMethod.paymentMethodId !== expectedPaymentMethodId) {
    return {
      targetStatus: "MISMATCH_REVIEW",
      reason: "WRONG_PAYMENT_METHOD",
      ...quantities,
    };
  }
  if (due.greaterThan(0)) {
    return { targetStatus: "MISMATCH_REVIEW", reason: "UNDERPAYMENT", ...quantities };
  }
  if (due.lessThan(0)) {
    return { targetStatus: "MISMATCH_REVIEW", reason: "OVERPAYMENT", ...quantities };
  }
  return { targetStatus: "CONFIRMED", reason: null, ...quantities };
}
