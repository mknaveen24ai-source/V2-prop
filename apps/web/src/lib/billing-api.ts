import type {
  AffiliateOwnRead,
  RollingBillingDashboard,
} from "@propfirm/contracts/rolling-billing";
import { ApiClientError, createPublicApiClient } from "./api-client";
import {
  isAffiliateOwnRead,
  isRollingBillingDashboard,
  parseAffiliateOwnRead,
  parseRollingBillingDashboard,
} from "./rolling-billing-api";
export interface SubscriptionView {
  nextRenewalDeadline?: string | null;
  nextPaymentWindow?: { start: string; end: string } | null;
  subscriptionId: string;
  productId?: string;
  accountSize: string;
  weeklyFee: string;
  fundedUnlockFee: string;
  billingState: string;
  paidThrough: string | null;
  renewalAnchor: string;
  billingEntitled: boolean;
  independentRiskStatus: string | null;
  renewalEligible: boolean;
  fundedUnlockEligible: boolean;
  evaluationChallengeId: string | null;
  fundedAccountId: string | null;
}
export interface BillingPayment {
  obligation_id: string;
  subscription_id: string;
  purpose: string;
  amount: string;
  period_start: string;
  period_end: string;
  deadline: string;
  obligation_state: string;
  invoice_issued_at: string | null;
  invoice_valid_until: string | null;
  settled_at: string | null;
  payment_id: string | null;
  payment_status: string | null;
  checkout_link: string | null;
}
export interface BillingDashboard {
  page?: number;
  nextPage?: number | null;
  asOf: string;
  paymentWindowOpen: boolean;
  nextPaymentWindow: { start: string; end: string };
  nextEligibleWeek: string;
  subscriptions: SubscriptionView[];
  payments: BillingPayment[];
}
export interface BillingInvoice {
  paymentId: string;
  status: string;
  amount: string;
  checkoutLink: string | null;
  expiresAt: string | null;
}
export interface TradingEntitlement {
  validUntil: string;
  asOf: string;
  exposureAllowed: boolean;
  reason: string | null;
  independentRiskStatus: string;
  session: {
    code: string;
    executable: boolean;
    exposureAllowed: boolean;
    mandatoryCloseAt: string | null;
    fridayMarketCloseAt: string | null;
  };
  unresolvedClosures: { position_id: string; state: string; last_error: string | null }[];
}
export interface AffiliateDashboard {
  page?: number;
  nextPage?: number | null;
  codes: { code: string; status: string }[];
  attribution: { code: string | null; qualifying_purchase_count: string } | null;
  commissions: {
    id: string;
    rate: string;
    basis: string;
    amount: string;
    purpose: string;
    created_at: string;
    payment_id: string;
  }[];
  firstPurchaseRate: string;
  subsequentRate: string;
  unlockBasis: string;
}
async function read<T>(path: string, signal?: AbortSignal): Promise<T> {
  return (
    await createPublicApiClient().request<{ data: T }>(`/api/v1/${path}`, {
      ...(signal ? { signal } : {}),
    })
  ).data;
}
async function write<T>(path: string, input: unknown, key: string): Promise<T> {
  return (
    await createPublicApiClient().request<{ data: T }>(`/api/v1/${path}`, {
      method: "POST",
      json: input,
      headers: { "idempotency-key": key },
    })
  ).data;
}
/** The dashboard is rolling-aware (has `rolling`) or the legacy calendar dashboard. */
export type BillingDashboardResponse = BillingDashboard | RollingBillingDashboard;
/** The affiliate read is the rolling own read (tier, balance) or the legacy flat-rate read. */
export type AffiliateDashboardResponse = AffiliateDashboard | AffiliateOwnRead;
export const billingDashboard = async (
  signal?: AbortSignal,
  page = 0,
): Promise<BillingDashboardResponse> => {
  const value = await read<unknown>(`billing/dashboard${page ? "?page=" + page : ""}`, signal);
  return isRollingBillingDashboard(value)
    ? parseRollingBillingDashboard(value)
    : (value as BillingDashboard);
};
export const affiliateDashboard = async (
  signal?: AbortSignal,
  page = 0,
): Promise<AffiliateDashboardResponse> => {
  const value = await read<unknown>(`billing/affiliate${page ? "?page=" + page : ""}`, signal);
  return isAffiliateOwnRead(value) ? parseAffiliateOwnRead(value) : (value as AffiliateDashboard);
};
export const billingPayment = (id: string, signal?: AbortSignal) =>
  read<BillingInvoice>(`billing/payments/${encodeURIComponent(id)}`, signal);
export const tradingEntitlement = (id: string, symbol: string, signal?: AbortSignal) =>
  read<TradingEntitlement>(
    `trading/accounts/${encodeURIComponent(id)}/entitlement?symbol=${encodeURIComponent(symbol)}`,
    signal,
  );
export interface CouponPreview {
  couponCode: string;
  campaignName: string;
  description: string;
  couponVersion: string;
  baseAmount: string;
  discountAmount: string;
  finalAmount: string;
  free: boolean;
}
export interface PromotionalObligation {
  obligationId: string;
  subscriptionId: string;
  amount: string;
  baseAmount: string;
  discountAmount: string;
  state: string;
  periodStart: string;
  evaluationChallengeId: string | null;
}
export const previewBillingCoupon = (input: {
  productId: string;
  couponCode: string;
  purpose: string;
  subscriptionId?: string;
}) => write<CouponPreview>("billing/coupons/preview", input, crypto.randomUUID());
export const previewWeeklyCoupon = (productId: string, couponCode: string) =>
  previewBillingCoupon({ productId, couponCode, purpose: "SUBSCRIPTION_PURCHASE" });
/** Call only after the trader ticked the checkout confirmation (D-49): the server records that
 * acceptance of the current Terms, Refund Policy and Risk Disclosure before the purchase. */
export const purchaseSubscription = (
  productId: string,
  affiliateCode: string,
  key: string,
  coupon?: CouponPreview,
) =>
  write<PromotionalObligation>(
    "billing/subscriptions",
    {
      productId,
      acceptCheckoutPolicies: true,
      ...(affiliateCode ? { affiliateCode } : {}),
      ...(coupon ? { couponCode: coupon.couponCode, couponVersion: coupon.couponVersion } : {}),
    },
    key,
  );
export const createBillingObligation = (
  id: string,
  purpose: "SUBSCRIPTION_RENEWAL" | "FUNDED_UNLOCK",
  key: string,
  coupon?: CouponPreview,
) =>
  write<{ obligationId: string; amount: string; state?: string }>(
    `billing/subscriptions/${encodeURIComponent(id)}/obligations`,
    {
      purpose,
      ...(coupon ? { couponCode: coupon.couponCode, couponVersion: coupon.couponVersion } : {}),
    },
    key,
  );
export const createBillingInvoice = (id: string, key: string) =>
  write<BillingInvoice>(`billing/obligations/${encodeURIComponent(id)}/payments`, {}, key);
/** Retain uncertain mutation keys across refresh and retries. The server scopes
 * keys by the authenticated user and immutable obligation, and owns all amounts. */
export function billingRetryKey(scope: string): string {
  // Keep this storage namespace stable: retaining an uncertain key across a
  // refresh prevents a second purchase or invoice on retry.
  const name = `prop-venturas:billing:${scope}`;
  let key = sessionStorage.getItem(name);
  if (!key) {
    key = crypto.randomUUID();
    sessionStorage.setItem(name, key);
  }
  return key;
}
/** Forget an uncertain mutation key once its outcome is definitive (success or a definitive refusal). */
export function clearBillingRetryKey(scope: string): void {
  sessionStorage.removeItem(`prop-venturas:billing:${scope}`);
}
export function billingError(e: unknown): string {
  const messages: Record<string, string> = {
    COUPON_NOT_FOUND: "Coupon not found. Check the code and try again.",
    COUPON_EXPIRED: "This coupon has expired.",
    COUPON_INACTIVE: "This coupon is inactive.",
    COUPON_DRAFT: "This coupon is not active yet.",
    COUPON_SCHEDULED: "This coupon has not started yet.",
    COUPON_PRODUCT_NOT_ELIGIBLE:
      "This coupon does not apply to the selected account size or product.",
    COUPON_PURPOSE_NOT_ELIGIBLE: "This coupon does not apply to this payment purpose.",
    COUPON_EXHAUSTED: "This coupon has no available uses remaining.",
    COUPON_BUDGET_EXHAUSTED: "This campaign has no remaining discount budget.",
    COUPON_CUSTOMER_LIMIT:
      "You have reached this coupon’s customer limit. Check your dashboard for an existing claim.",
    COUPON_FIRST_PURCHASE_ONLY: "This coupon is limited to first-time customers.",
    COUPON_CUSTOMER_NOT_ELIGIBLE: "This coupon is restricted to authorized customers.",
    COUPON_CHANGED: "The coupon terms changed. Remove it and apply it again before continuing.",
    COUPON_PERIOD_NOT_ELIGIBLE:
      "This coupon applies to a different weekly period. Use a new coupon for this week.",
    COUPON_CONFLICTING_PROMOTION:
      "This billing obligation already has a promotion. Review the existing invoice.",
    COUPON_AFFILIATE_MUTUALLY_EXCLUSIVE: "A new affiliate code cannot be combined with a coupon.",
    COUPON_AFFILIATE_POLICY_REQUIRED:
      "Discounted payments with an existing affiliate referral require an approved commission policy.",
    COUPON_FREE_GRANT_NOT_APPROVED: "This zero-payment promotion has not been authorized.",
    COUPON_RESERVATION_RELEASED:
      "This reservation expired. Apply the coupon to a new eligible purchase.",
    COUPON_ORIGINAL_PRICE_CHANGED:
      "This retry belongs to an earlier price. Review the original subscription in your dashboard before continuing.",
    RATE_LIMITED: "Too many coupon attempts. Wait a minute and try again.",
  };
  if (e instanceof ApiClientError && e.code && messages[e.code]) return messages[e.code]!;
  return e instanceof Error
    ? (messages[e.message] ?? e.message)
    : "Billing is unavailable. Please retry.";
}
export function safeInvoiceLink(value: string | null): string | null {
  if (!value) return null;
  try {
    const u = new URL(value);
    return u.protocol === "https:" && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
}
