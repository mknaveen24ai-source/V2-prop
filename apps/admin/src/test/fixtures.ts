export const adminSession = {
  id: "00000000-0000-4000-8000-000000000001",
  device_id: "desk-1",
  user_agent: "Test browser",
  created_ip: "2001:db8::1",
  last_ip: "2001:db8::2",
  created_at: "2026-09-01T00:00:00.000Z",
  last_active_at: "2026-09-02T00:00:00.000Z",
  expires_at: "2026-10-01T00:00:00.000Z",
  idle_expires_at: null,
  revoked_at: null,
};

export const trader = {
  id: "00000000-0000-4000-8000-000000000002",
  displayNumber: "10021",
  email: "long.email.address@example.com",
  emailVerifiedAt: null,
  status: "ACTIVE",
  profile: { firstName: "Ava", lastName: "Patel", countryCode: "IN", marketingConsent: false },
  createdAt: "2026-09-01T00:00:00.000Z",
  updatedAt: "2026-09-02T00:00:00.000Z",
};

export const traderDetail = {
  ...trader,
  counts: {
    accounts: 2,
    challenges: 1,
    funded: 0,
    payments: 3,
    payouts: 0,
    supportTickets: 1,
    activeSessions: 1,
  },
};

export const traderSession = {
  id: "00000000-0000-4000-8000-000000000003",
  deviceId: "phone-1",
  createdIp: "2001:db8::100",
  lastIp: "2001:db8::101",
  userAgent: "Very long browser user agent ".repeat(15),
  approxCountry: "IN",
  approxRegion: "MH",
  createdAt: "2026-09-01T00:00:00.000Z",
  lastActiveAt: "2026-09-02T00:00:00.000Z",
  lastRefreshAt: null,
  expiresAt: "2026-10-01T00:00:00.000Z",
  idleExpiresAt: null,
  revokedAt: null,
  revokeReason: null,
};

export const payment = {
  paymentId: "00000000-0000-4000-8000-000000000004",
  checkoutId: "00000000-0000-4000-8000-000000000005",
  userId: trader.id,
  provider: "NOWPAYMENTS",
  providerReference: "4000000001",
  asset: "CRYPTO",
  network: "NOWPAYMENTS_HOSTED",
  expectedAssetQuantity: "0.000000000000000001",
  receivedAssetQuantity: "0.000000000000000000",
  expectedUsdAmount: "100.000000000000000001",
  currency: "USD",
  providerStatus: "mismatch",
  reviewReason: "FULL_AMOUNT_UNPROVEN",
  status: "MISMATCH_REVIEW",
  createdAt: "2026-09-01T00:00:00.000Z",
  updatedAt: "2026-09-02T00:00:00.000Z",
};

export const paymentDetail = {
  ...payment,
  checkoutStatus: "PENDING",
  orders: [
    {
      orderId: "order-123",
      status: "PENDING",
      finalAmount: "100.000000000000000001",
      currency: "USD",
      createdAt: "2026-09-01T00:00:00.000Z",
      completedAt: null,
    },
  ],
  events: [
    {
      providerEventId: "event-123",
      normalizedStatus: "mismatch",
      receivedAt: "2026-09-02T00:00:00.000Z",
      processedAt: null,
    },
  ],
  invoiceFamily: [
    {
      transactionId: "txn-123",
      orderId: payment.paymentId,
      parentTransactionId: null,
      relationship: "ROOT",
      providerStatus: "mismatch",
      sourceAmount: "100.000000000000000001",
      sourceCurrency: "USD",
      cryptoAmount: "0.000000000000000001",
      cryptoCurrency: "BTC",
      receivedAmount: "0.000000000000000000",
      switchId: null,
      firstSeenAt: "2026-09-01T00:00:00.000Z",
      lastSeenAt: "2026-09-02T00:00:00.000Z",
    },
  ],
  reconciliationAttempts: [
    {
      trigger: "CALLBACK",
      outcome: "SUCCEEDED",
      providerStatus: "mismatch",
      errorCode: null,
      startedAt: "2026-09-02T00:00:00.000Z",
      completedAt: "2026-09-02T00:00:00.000Z",
    },
  ],
};

export function ok(data: unknown): Response {
  return new Response(JSON.stringify({ data, meta: { requestId: "test-request" } }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

export function fail(status: number, code: string, message: string): Response {
  return new Response(
    JSON.stringify({ error: { code, message }, meta: { requestId: "test-request" } }),
    {
      status,
      headers: { "content-type": "application/json" },
    },
  );
}

export type Handler = (url: URL, init: RequestInit) => Response | Promise<Response>;
export function installFetch(handler: Handler): { calls: { url: URL; init: RequestInit }[] } {
  const calls: { url: URL; init: RequestInit }[] = [];
  const implementation = async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(
      input instanceof Request ? input.url : input instanceof URL ? input.href : input,
      "http://localhost",
    );
    calls.push({ url, init });
    return handler(url, init);
  };
  vi.stubGlobal("fetch", implementation);
  return { calls };
}

export function defaultHandler(url: URL): Response {
  const path = url.pathname;
  if (path.endsWith("/auth/sessions")) return ok([adminSession]);
  if (path.endsWith("/payments"))
    return ok({ items: [payment], pagination: { limit: 50, offset: 0, hasMore: false } });
  if (path.endsWith(`/payments/${payment.paymentId}`)) return ok(paymentDetail);
  if (path.endsWith(`/users/${trader.id}/sessions`)) return ok([traderSession]);
  if (path.endsWith(`/users/${trader.id}`)) return ok(traderDetail);
  if (path.endsWith("/users") || path.endsWith("/users/search")) return ok([trader]);
  return fail(404, "NOT_FOUND", "Not found");
}
import { vi } from "vitest";
