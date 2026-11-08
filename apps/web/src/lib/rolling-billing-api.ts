import {
  affiliateOwnReadSchema,
  affiliateWithdrawalRequestResponseSchema,
  type AffiliateWithdrawalRequest,
  type AffiliateWithdrawalRequestResponse,
  ROLLING_BILLING_ERROR_CODES,
  rollingBillingDashboardSchema,
  rollingObligationViewSchema,
  rollingPayoutEligibilitySchema,
  rollingQuoteResponseSchema,
  type AffiliateOwnRead,
  type RollingBillingDashboard,
  type RollingFundedActivationRequest,
  type RollingObligationView,
  type RollingPurchaseRequest,
  type RollingQuoteRequest,
  type RollingQuoteResponse,
  type RollingRenewalRequest,
} from "@propfirm/contracts/rolling-billing";
import { ApiClientError, createPublicApiClient } from "./api-client";
import { markRollingCapability } from "./rolling-capability";

/**
 * Rolling billing client (PV-ROLLING-MODEL-002 Phase 8). Every shape is parsed with the frozen
 * contract schemas; amounts and versions stay exact strings. Rolling financial actions are gated
 * by what the server answers: until the rolling controllers are registered the quote, purchase,
 * renewal and funded activation routes answer 404 or ROLLING_BILLING_NOT_ENABLED, and callers show
 * the unavailable state instead of a dead action.
 */

/** The server does not offer the rolling financial action (yet). */
export class RollingBillingUnavailableError extends Error {
  override readonly name = "RollingBillingUnavailableError";
  constructor() {
    super("ROLLING_BILLING_UNAVAILABLE");
  }
}

/** The server rejected an out-of-date quote; the caller must re-quote and reconfirm. */
export class RollingStaleQuoteError extends Error {
  override readonly name = "RollingStaleQuoteError";
  constructor() {
    super("BILLING_STALE_PREVIEW");
  }
}

export function isRollingBillingUnavailable(error: unknown): boolean {
  if (error instanceof RollingBillingUnavailableError) return true;
  if (!(error instanceof ApiClientError)) return false;
  if (error.code === "ROLLING_BILLING_NOT_ENABLED") return true;
  // A route that is not registered answers 404/501 without one of the rolling billing codes; a
  // 404 that carries a rolling code (for example SUBSCRIPTION_NOT_FOUND) is a real answer.
  const known = (ROLLING_BILLING_ERROR_CODES as readonly string[]).includes(error.code ?? "");
  return (error.status === 404 || error.status === 501) && !known;
}

function translate(error: unknown): never {
  if (isRollingBillingUnavailable(error)) throw new RollingBillingUnavailableError();
  if (error instanceof ApiClientError && error.code === "BILLING_STALE_PREVIEW") {
    throw new RollingStaleQuoteError();
  }
  throw error;
}

async function post<T>(
  path: string,
  input: unknown,
  parse: (value: unknown) => T,
  key?: string,
  signal?: AbortSignal,
): Promise<T> {
  try {
    const response = await createPublicApiClient().request<{ data: unknown }>(`/api/v1/${path}`, {
      method: "POST",
      json: input,
      ...(key === undefined ? {} : { headers: { "idempotency-key": key } }),
      ...(signal === undefined ? {} : { signal }),
    });
    const parsed = parse(response.data);
    markRollingCapability("AVAILABLE");
    return parsed;
  } catch (error) {
    if (isRollingBillingUnavailable(error)) markRollingCapability("UNAVAILABLE");
    return translate(error);
  }
}

export const readRollingQuote = (
  request: RollingQuoteRequest,
  signal?: AbortSignal,
): Promise<RollingQuoteResponse> =>
  post(
    "billing/quotes",
    request,
    (value) => rollingQuoteResponseSchema.parse(value),
    undefined,
    signal,
  );

export const issueRollingPurchase = (
  request: RollingPurchaseRequest,
  key: string,
): Promise<RollingObligationView> =>
  post("billing/subscriptions", request, (value) => rollingObligationViewSchema.parse(value), key);

export const issueRollingRenewal = (
  subscriptionId: string,
  request: RollingRenewalRequest,
  key: string,
): Promise<RollingObligationView> =>
  post(
    `billing/subscriptions/${encodeURIComponent(subscriptionId)}/renewals`,
    request,
    (value) => rollingObligationViewSchema.parse(value),
    key,
  );

/** Paid Funded activation. PROPOSED route: absent until the server registers it (then 404). */
export const issueRollingFundedActivation = (
  request: RollingFundedActivationRequest,
  key: string,
): Promise<RollingObligationView> =>
  post(
    "billing/funded-activations",
    request,
    (value) => rollingObligationViewSchema.parse(value),
    key,
  );

/** The two dashboard shapes: rolling-aware (has `rolling`) and the legacy calendar dashboard. */
export function isRollingBillingDashboard(value: unknown): value is RollingBillingDashboard {
  return typeof value === "object" && value !== null && "rolling" in value;
}

export function parseRollingBillingDashboard(value: unknown): RollingBillingDashboard {
  return rollingBillingDashboardSchema.parse(value);
}

export function isAffiliateOwnRead(value: unknown): value is AffiliateOwnRead {
  return typeof value === "object" && value !== null && "tier" in value && "balance" in value;
}

export function parseAffiliateOwnRead(value: unknown): AffiliateOwnRead {
  return affiliateOwnReadSchema.parse(value);
}

export function parseRollingPayoutEligibility(value: unknown) {
  return rollingPayoutEligibilitySchema.parse(value);
}

/**
 * Stable retry scope for one exact financial intent. Every body field is part of the scope, so a
 * changed selection (weeks, coupon, affiliate code, confirmed net) starts a new intent while an
 * uncertain outcome of the same intent retries with the same key.
 */
export function rollingIntentScope(parts: {
  readonly kind: "purchase" | "renewal" | "funded-activation";
  readonly target: string;
  readonly weeks: number;
  readonly couponCode?: string | undefined;
  readonly affiliateCode?: string | undefined;
  readonly expectedNetAmount?: string | undefined;
}): string {
  return [
    "rolling",
    parts.kind,
    parts.target,
    String(parts.weeks),
    parts.couponCode?.trim().toUpperCase() ?? "",
    parts.affiliateCode?.trim().toUpperCase() ?? "",
    parts.expectedNetAmount ?? "",
  ].join(":");
}

const MESSAGES: Readonly<Record<string, string>> = {
  WEEKS_NOT_OFFERED: "That number of weeks is not offered for this account.",
  WEEKLY_PRODUCT_NOT_SALEABLE: "This product is not on sale.",
  SUBSCRIPTION_NOT_ACTIVATED: "Renewal opens after the account is activated.",
  BILLING_OBLIGATION_NOT_PAYABLE:
    "This invoice can no longer be paid. Review your billing history.",
  ACCOUNT_TERMINAL: "This account is permanently closed. Payment cannot reopen it.",
  ACCOUNT_COMPLETED: "This account phase is completed.",
  FUNDED_KYC_NOT_APPROVED: "Identity verification must be approved before Funded activation.",
  FUNDED_CAPACITY_EXCEEDED: "Funded capacity is currently full.",
  FUNDED_ACTIVATION_NOT_PENDING: "This Funded account is not waiting for activation.",
  FREE_FUNDED_FORBIDDEN: "Funded activation cannot be free.",
  IDEMPOTENCY_CONFLICT:
    "This request conflicts with an earlier one. Refresh your billing page before trying again.",
  BILLING_STALE_PREVIEW: "The price changed. Review the new total before continuing.",
  COUPON_AFFILIATE_MUTUALLY_EXCLUSIVE: "A new affiliate code cannot be combined with a coupon.",
  COUPON_ZERO_CONSIDERATION_NOT_PAYABLE: "This coupon cannot produce a free payment.",
  UNATTRIBUTED_MULTIWEEK_POLICY_REQUIRED:
    "Multi-week purchases without a recorded referral are not available yet.",
};

export function rollingBillingMessage(error: unknown): string {
  if (isRollingBillingUnavailable(error)) {
    return "Rolling weekly billing is not available yet. No payment was created.";
  }
  if (error instanceof RollingStaleQuoteError) return MESSAGES["BILLING_STALE_PREVIEW"]!;
  if (error instanceof ApiClientError && error.code && MESSAGES[error.code]) {
    return MESSAGES[error.code]!;
  }
  return "Billing is unavailable. No payment was created. Please retry.";
}

/** Exact USD text with eight decimals from user input; `null` when it is not an exact amount. */
export function toExactUsdAmount(input: string): string | null {
  const match = /^(0|[1-9]\d{0,15})(?:\.(\d{1,8}))?$/.exec(input.trim());
  if (match === null) return null;
  return `${match[1]}.${(match[2] ?? "").padEnd(8, "0")}`;
}

/**
 * Affiliate withdrawal request (POST /affiliate/withdrawals). The route is staged: until the
 * server registers it the call answers 404 and the caller shows the unavailable state. This
 * request only records a request; it never sends funds and is never retried automatically.
 */
export function requestAffiliateWithdrawal(
  request: AffiliateWithdrawalRequest,
  key: string,
): Promise<AffiliateWithdrawalRequestResponse> {
  return post(
    "affiliate/withdrawals",
    request,
    (value) => affiliateWithdrawalRequestResponseSchema.parse(value),
    key,
  );
}
