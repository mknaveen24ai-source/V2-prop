import { createPublicApiClient } from "./api-client";
export interface SubscriptionView {
  nextRenewalDeadline?: string | null;
  nextPaymentWindow?: { start: string; end: string } | null;
  subscriptionId: string;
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
export const billingDashboard = (signal?: AbortSignal, page = 0) =>
  read<BillingDashboard>(`billing/dashboard${page ? "?page=" + page : ""}`, signal);
export const affiliateDashboard = (signal?: AbortSignal, page = 0) =>
  read<AffiliateDashboard>(`billing/affiliate${page ? "?page=" + page : ""}`, signal);
export const billingPayment = (id: string, signal?: AbortSignal) =>
  read<BillingInvoice>(`billing/payments/${encodeURIComponent(id)}`, signal);
export const tradingEntitlement = (id: string, symbol: string, signal?: AbortSignal) =>
  read<TradingEntitlement>(
    `trading/accounts/${encodeURIComponent(id)}/entitlement?symbol=${encodeURIComponent(symbol)}`,
    signal,
  );
export const purchaseSubscription = (productId: string, affiliateCode: string, key: string) =>
  write<{ obligationId: string; subscriptionId: string; amount: string }>(
    "billing/subscriptions",
    { productId, ...(affiliateCode ? { affiliateCode } : {}) },
    key,
  );
export const createBillingObligation = (
  id: string,
  purpose: "SUBSCRIPTION_RENEWAL" | "FUNDED_UNLOCK",
  key: string,
) =>
  write<{ obligationId: string; amount: string }>(
    `billing/subscriptions/${encodeURIComponent(id)}/obligations`,
    { purpose },
    key,
  );
export const createBillingInvoice = (id: string, key: string) =>
  write<BillingInvoice>(`billing/obligations/${encodeURIComponent(id)}/payments`, {}, key);
/** Retain uncertain mutation keys across refresh and retries. The server scopes
 * keys by the authenticated user and immutable obligation, and owns all amounts. */
export function billingRetryKey(scope: string): string {
  const name = `pipzora:billing:${scope}`;
  let key = sessionStorage.getItem(name);
  if (!key) {
    key = crypto.randomUUID();
    sessionStorage.setItem(name, key);
  }
  return key;
}
export function billingError(e: unknown): string {
  return e instanceof Error ? e.message : "Billing is unavailable. Please retry.";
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
