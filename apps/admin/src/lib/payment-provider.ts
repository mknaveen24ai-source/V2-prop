/** Provider ids a payment row may carry (mirrors `@propfirm/contracts` `PAYMENT_PROVIDERS`). */
export const PAYMENT_PROVIDER_FILTERS = [
  { value: "NOWPAYMENTS", label: "NOWPayments" },
  { value: "MOCK", label: "Mock (local and test)" },
  { value: "PLISIO", label: "Plisio (retired, history)" },
  { value: "BTCPAY_SERVER", label: "BTCPay (historical)" },
] as const;

const PROVIDER_LABELS: Readonly<Record<string, string>> = Object.fromEntries(
  PAYMENT_PROVIDER_FILTERS.map((entry) => [entry.value, entry.label]),
);

/** Display label for a provider id; unknown ids are shown exactly as stored. */
export function paymentProviderLabel(provider: string): string {
  return PROVIDER_LABELS[provider] ?? provider;
}

/** Providers that are polled and can be reconciled; retired providers stay read-only. */
export function isActivePaymentProvider(provider: string): boolean {
  return provider === "NOWPAYMENTS" || provider === "MOCK";
}

/**
 * Review reason codes as written by the settlement policy. The code is always shown exactly; the
 * sentence only explains what the operator should verify. Unknown codes fall back to the code.
 */
const REVIEW_REASONS: Readonly<Record<string, string>> = {
  UNDERPAID: "The provider reports a partial payment. Nothing was settled or summed.",
  FULL_AMOUNT_UNPROVEN:
    "The provider says finished, but the received amount does not prove the full required amount.",
  MULTI_PAYMENT:
    "More than one provider payment exists under this invoice. Payments are never summed automatically.",
  ASSET_NOT_APPROVED: "The coin or network received is not on the approved list.",
  INVOICE_BINDING_UNPROVEN:
    "The provider payment could not be proven to belong to this local invoice.",
  INVOICE_VALIDITY_UNPROVEN:
    "Settlement was verified after the checkout deadline, so it is held for an operator.",
  RECEIVED_BUT_NOT_SETTLEABLE:
    "Funds arrived on a payment the provider closed as failed or expired.",
  STATUS_UNKNOWN: "The provider returned a status this system does not recognise.",
  RECONCILIATION_FAILURES_EXHAUSTED:
    "Automatic reconciliation reached its consecutive failure limit and needs an operator.",
  LATE_PAYMENT: "Payment evidence arrived after the checkout window (historical rule).",
  LATE_OR_PARTIAL_PAYMENT: "Late or partial payment (historical rule).",
  CANCELLED_WITH_FUNDS: "The invoice was cancelled but funds were received (historical rule).",
  AMOUNT_MISMATCH: "The amount did not match the order (historical rule).",
  PROVIDER_ERROR_WITH_FUNDS: "The provider errored although funds were received (historical rule).",
  UNSUPPORTED_PROVIDER_STATUS: "The provider status was not supported (historical rule).",
};

export function paymentReviewReasonExplanation(code: string): string | null {
  return REVIEW_REASONS[code] ?? null;
}
