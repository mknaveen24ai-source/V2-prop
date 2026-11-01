import { adminClient, AdminApiError } from "./api-client";

export { AdminApiError };

type Data = Record<string, unknown>;
const API = "/api/v1/admin";

function object(value: unknown, name: string): Data {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw invalid(name);
  return value as Data;
}
function invalid(name: string): AdminApiError {
  return new AdminApiError(200, "INVALID_RESPONSE", `The service returned invalid ${name} data.`);
}
function str(value: unknown, name: string): string {
  if (typeof value !== "string") throw invalid(name);
  return value;
}
function nullable(value: unknown, name: string): string | null {
  return value === null ? null : str(value, name);
}
const DECIMAL = /^(?:0|[1-9]\d*)(?:\.\d+)?$/;
function decimal(value: unknown, name: string): string {
  if (typeof value !== "string" || !DECIMAL.test(value)) throw invalid(name);
  return value;
}
function nullableDecimal(value: unknown, name: string): string | null {
  return value === null ? null : decimal(value, name);
}
function bool(value: unknown, name: string): boolean {
  if (typeof value !== "boolean") throw invalid(name);
  return value;
}
function integer(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw invalid(name);
  return value;
}
function array<T>(value: unknown, name: string, parse: (value: unknown) => T): T[] {
  if (!Array.isArray(value)) throw invalid(name);
  return value.map(parse);
}

export interface AdminSession {
  id: string;
  deviceId: string | null;
  userAgent: string | null;
  createdIp: string | null;
  lastIp: string | null;
  createdAt: string;
  lastActiveAt: string;
  expiresAt: string;
  idleExpiresAt: string | null;
  revokedAt: string | null;
}
function session(value: unknown): AdminSession {
  const v = object(value, "session");
  return {
    id: str(v["id"], "session ID"),
    deviceId: nullable(v["device_id"], "device"),
    userAgent: nullable(v["user_agent"], "user agent"),
    createdIp: nullable(v["created_ip"], "created IP"),
    lastIp: nullable(v["last_ip"], "last IP"),
    createdAt: str(v["created_at"], "created date"),
    lastActiveAt: str(v["last_active_at"], "last active date"),
    expiresAt: str(v["expires_at"], "expiry"),
    idleExpiresAt: nullable(v["idle_expires_at"], "idle expiry"),
    revokedAt: nullable(v["revoked_at"], "revocation"),
  };
}
export function sessions(signal?: AbortSignal): Promise<AdminSession[]> {
  return adminClient
    .request(`${API}/auth/sessions`, { authenticated: true, signal })
    .then((v) => array(v, "sessions", session));
}
export async function login(
  email: string,
  password: string,
): Promise<{ twoFactorRequired: true; challengeExpiresAt: string } | { twoFactorRequired: false }> {
  const v = object(
    await adminClient.request(`${API}/auth/login`, { method: "POST", json: { email, password } }),
    "login",
  );
  if (!bool(v["twoFactorRequired"], "login")) {
    if (bool(v["authenticated"], "login") !== true) throw invalid("login");
    return { twoFactorRequired: false };
  }
  return {
    twoFactorRequired: true,
    challengeExpiresAt: str(v["challengeExpiresAt"], "challenge expiry"),
  };
}
export async function verify2fa(input: { code: string } | { recoveryCode: string }): Promise<void> {
  const v = object(
    await adminClient.request(`${API}/auth/verify-2fa`, { method: "POST", json: input }),
    "verification",
  );
  if (bool(v["authenticated"], "verification") !== true) throw invalid("verification");
}
export async function logout(): Promise<void> {
  const v = object(
    await adminClient.request(`${API}/auth/logout`, { method: "POST", authenticated: true }),
    "logout",
  );
  if (bool(v["loggedOut"], "logout") !== true) throw invalid("logout");
}
export async function logoutAll(): Promise<void> {
  const v = object(
    await adminClient.request(`${API}/auth/logout-all`, { method: "POST", authenticated: true }),
    "logout",
  );
  if (bool(v["loggedOut"], "logout") !== true) throw invalid("logout");
}
export async function revokeSession(id: string): Promise<void> {
  const v = object(
    await adminClient.request(`${API}/auth/sessions/${encodeURIComponent(id)}`, {
      method: "DELETE",
      authenticated: true,
    }),
    "revocation",
  );
  if (bool(v["revoked"], "revocation") !== true) throw invalid("revocation");
}

export interface Trader {
  id: string;
  displayNumber: string;
  email: string;
  emailVerifiedAt: string | null;
  status: string;
  profile: {
    firstName: string;
    lastName: string | null;
    countryCode: string | null;
    marketingConsent: boolean | null;
  } | null;
  createdAt: string;
  updatedAt: string;
}
function trader(value: unknown): Trader {
  const v = object(value, "trader");
  const p = v["profile"] === null ? null : object(v["profile"], "profile");
  return {
    id: str(v["id"], "trader ID"),
    displayNumber: str(v["displayNumber"], "display number"),
    email: str(v["email"], "email"),
    emailVerifiedAt: nullable(v["emailVerifiedAt"], "email verification"),
    status: str(v["status"], "status"),
    profile:
      p === null
        ? null
        : {
            firstName: str(p["firstName"], "first name"),
            lastName: nullable(p["lastName"], "last name"),
            countryCode: nullable(p["countryCode"], "country"),
            marketingConsent:
              p["marketingConsent"] === null
                ? null
                : bool(p["marketingConsent"], "marketing consent"),
          },
    createdAt: str(v["createdAt"], "created date"),
    updatedAt: str(v["updatedAt"], "updated date"),
  };
}
export interface TraderFilters {
  query?: string;
  status?: string;
  country?: string;
  createdFrom?: string;
  createdTo?: string;
  funded?: string;
  affiliate?: string;
  openSupportTicket?: string;
  limit: number;
}
export async function traders(filters: TraderFilters, signal?: AbortSignal): Promise<Trader[]> {
  const { query, ...rest } = filters;
  if (query?.trim()) {
    const body: Record<string, unknown> = { limit: rest.limit, query: query.trim() };
    if (rest.status) body["statuses"] = [rest.status];
    if (rest.country) body["country"] = rest.country;
    if (rest.createdFrom) body["createdFrom"] = rest.createdFrom;
    if (rest.createdTo) body["createdTo"] = rest.createdTo;
    for (const key of ["funded", "affiliate", "openSupportTicket"] as const) {
      if (rest[key]) body[key] = rest[key] === "true";
    }
    return array(
      await adminClient.request(`${API}/users/search`, {
        method: "POST",
        json: body,
        authenticated: true,
        signal,
      }),
      "traders",
      trader,
    );
  }
  const params = new URLSearchParams({ limit: String(rest.limit) });
  for (const key of [
    "status",
    "country",
    "createdFrom",
    "createdTo",
    "funded",
    "affiliate",
    "openSupportTicket",
  ] as const) {
    if (rest[key]) params.set(key, rest[key]);
  }
  return array(
    await adminClient.request(`${API}/users?${params}`, { authenticated: true, signal }),
    "traders",
    trader,
  );
}
export interface TraderDetail extends Trader {
  counts: Record<
    | "accounts"
    | "challenges"
    | "funded"
    | "payments"
    | "payouts"
    | "supportTickets"
    | "activeSessions",
    number
  >;
}
export async function traderDetail(id: string, signal?: AbortSignal): Promise<TraderDetail> {
  const v = object(
    await adminClient.request(`${API}/users/${encodeURIComponent(id)}`, {
      authenticated: true,
      signal,
    }),
    "trader detail",
  );
  const counts = object(v["counts"], "counts");
  return {
    ...trader(v),
    counts: {
      accounts: integer(counts["accounts"], "accounts"),
      challenges: integer(counts["challenges"], "challenges"),
      funded: integer(counts["funded"], "funded"),
      payments: integer(counts["payments"], "payments"),
      payouts: integer(counts["payouts"], "payouts"),
      supportTickets: integer(counts["supportTickets"], "support tickets"),
      activeSessions: integer(counts["activeSessions"], "active sessions"),
    },
  };
}
export interface TraderSession extends AdminSession {
  approxCountry: string | null;
  approxRegion: string | null;
  lastRefreshAt: string | null;
  revokeReason: string | null;
}
export async function traderSessions(id: string, signal?: AbortSignal): Promise<TraderSession[]> {
  return array(
    await adminClient.request(`${API}/users/${encodeURIComponent(id)}/sessions`, {
      authenticated: true,
      signal,
    }),
    "trader sessions",
    (value) => {
      const v = object(value, "trader session");
      return {
        id: str(v["id"], "session ID"),
        deviceId: nullable(v["deviceId"], "device"),
        userAgent: nullable(v["userAgent"], "user agent"),
        createdIp: nullable(v["createdIp"], "created IP"),
        lastIp: nullable(v["lastIp"], "last IP"),
        createdAt: str(v["createdAt"], "created date"),
        lastActiveAt: str(v["lastActiveAt"], "last active date"),
        expiresAt: str(v["expiresAt"], "expiry"),
        idleExpiresAt: nullable(v["idleExpiresAt"], "idle expiry"),
        revokedAt: nullable(v["revokedAt"], "revocation"),
        approxCountry: nullable(v["approxCountry"], "country"),
        approxRegion: nullable(v["approxRegion"], "region"),
        lastRefreshAt: nullable(v["lastRefreshAt"], "refresh date"),
        revokeReason: nullable(v["revokeReason"], "revocation reason"),
      };
    },
  );
}
export async function traderAction(
  id: string,
  action: "suspend" | "reactivate" | "logout-all",
  reason: string,
): Promise<void> {
  await adminClient.request(`${API}/users/${encodeURIComponent(id)}/${action}`, {
    method: "POST",
    json: { reason },
    authenticated: true,
  });
}

export interface PaymentSummary {
  paymentId: string;
  checkoutId: string;
  userId: string;
  provider: string;
  providerReference: string | null;
  asset: string;
  network: string | null;
  expectedAssetQuantity: string | null;
  receivedAssetQuantity: string | null;
  expectedUsdAmount: string;
  currency: string;
  providerStatus: string | null;
  reviewReason: string | null;
  status: string;
  createdAt: string;
  updatedAt: string;
}
function paymentSummary(value: unknown): PaymentSummary {
  const v = object(value, "payment");
  return {
    paymentId: str(v["paymentId"], "payment ID"),
    checkoutId: str(v["checkoutId"], "checkout ID"),
    userId: str(v["userId"], "trader ID"),
    provider: str(v["provider"], "provider"),
    providerReference: nullable(v["providerReference"], "provider reference"),
    asset: str(v["asset"], "asset"),
    network: nullable(v["network"], "network"),
    expectedAssetQuantity: nullableDecimal(v["expectedAssetQuantity"], "expected quantity"),
    receivedAssetQuantity: nullableDecimal(v["receivedAssetQuantity"], "received quantity"),
    expectedUsdAmount: decimal(v["expectedUsdAmount"], "USD amount"),
    currency: str(v["currency"], "currency"),
    providerStatus: nullable(v["providerStatus"], "provider status"),
    reviewReason: nullable(v["reviewReason"], "review reason"),
    status: str(v["status"], "payment status"),
    createdAt: str(v["createdAt"], "created date"),
    updatedAt: str(v["updatedAt"], "updated date"),
  };
}
export interface PaymentPage {
  items: PaymentSummary[];
  pagination: { limit: number; offset: number; hasMore: boolean };
}
export async function paymentReviews(
  limit = 50,
  offset = 0,
  signal?: AbortSignal,
  filters: Readonly<{ provider?: string; status?: string; search?: string }> = {},
): Promise<PaymentPage> {
  const query = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  if (filters.provider !== undefined) query.set("provider", filters.provider);
  if (filters.status !== undefined) query.set("status", filters.status);
  if (filters.search !== undefined) query.set("search", filters.search);
  const v = object(
    await adminClient.request(`${API}/payments?${query.toString()}`, {
      authenticated: true,
      signal,
    }),
    "payment queue",
  );
  const p = object(v["pagination"], "pagination");
  const pageLimit = integer(p["limit"], "limit");
  if (pageLimit < 1 || pageLimit > 100) throw invalid("pagination");
  return {
    items: array(v["items"], "payments", paymentSummary),
    pagination: {
      limit: pageLimit,
      offset: integer(p["offset"], "offset"),
      hasMore: bool(p["hasMore"], "more pages"),
    },
  };
}
export interface PaymentDetail extends PaymentSummary {
  checkoutStatus: string;
  orders: {
    orderId: string;
    status: string;
    finalAmount: string;
    currency: string;
    createdAt: string;
    completedAt: string | null;
  }[];
  events: {
    providerEventId: string;
    normalizedStatus: string;
    receivedAt: string;
    processedAt: string | null;
  }[];
  invoiceFamily: {
    transactionId: string;
    orderId: string;
    parentTransactionId: string | null;
    relationship: string;
    providerStatus: string;
    sourceAmount: string | null;
    sourceCurrency: string | null;
    cryptoAmount: string | null;
    cryptoCurrency: string | null;
    receivedAmount: string | null;
    switchId: string | null;
    firstSeenAt: string;
    lastSeenAt: string;
  }[];
  reconciliationAttempts: {
    trigger: string;
    outcome: string;
    providerStatus: string | null;
    errorCode: string | null;
    startedAt: string;
    completedAt: string;
  }[];
}
export async function paymentDetail(id: string, signal?: AbortSignal): Promise<PaymentDetail> {
  const v = object(
    await adminClient.request(`${API}/payments/${encodeURIComponent(id)}`, {
      authenticated: true,
      signal,
    }),
    "payment review",
  );
  if (str(v["paymentId"], "payment ID") !== id) throw invalid("payment detail");
  return {
    ...paymentSummary(v),
    checkoutStatus: str(v["checkoutStatus"], "checkout status"),
    orders: array(v["orders"], "orders", (value) => {
      const o = object(value, "order");
      return {
        orderId: str(o["orderId"], "order ID"),
        status: str(o["status"], "order status"),
        finalAmount: decimal(o["finalAmount"], "order amount"),
        currency: str(o["currency"], "order currency"),
        createdAt: str(o["createdAt"], "order creation date"),
        completedAt: nullable(o["completedAt"], "order completion date"),
      };
    }),
    events: array(v["events"], "events", (value) => {
      const e = object(value, "event");
      return {
        providerEventId: str(e["providerEventId"], "event ID"),
        normalizedStatus: str(e["normalizedStatus"], "event status"),
        receivedAt: str(e["receivedAt"], "received date"),
        processedAt: nullable(e["processedAt"], "processed date"),
      };
    }),
    invoiceFamily: array(v["invoiceFamily"], "invoice family", (value) => {
      const invoice = object(value, "provider invoice");
      return {
        transactionId: str(invoice["transactionId"], "transaction ID"),
        orderId: str(invoice["orderId"], "provider order ID"),
        parentTransactionId: nullable(invoice["parentTransactionId"], "parent transaction ID"),
        relationship: str(invoice["relationship"], "invoice relationship"),
        providerStatus: str(invoice["providerStatus"], "provider status"),
        sourceAmount: nullableDecimal(invoice["sourceAmount"], "source amount"),
        sourceCurrency: nullable(invoice["sourceCurrency"], "source currency"),
        cryptoAmount: nullableDecimal(invoice["cryptoAmount"], "crypto amount"),
        cryptoCurrency: nullable(invoice["cryptoCurrency"], "crypto currency"),
        receivedAmount: nullableDecimal(invoice["receivedAmount"], "received amount"),
        switchId: nullable(invoice["switchId"], "switch ID"),
        firstSeenAt: str(invoice["firstSeenAt"], "first seen date"),
        lastSeenAt: str(invoice["lastSeenAt"], "last seen date"),
      };
    }),
    reconciliationAttempts: array(
      v["reconciliationAttempts"],
      "reconciliation attempts",
      (value) => {
        const attempt = object(value, "reconciliation attempt");
        return {
          trigger: str(attempt["trigger"], "attempt trigger"),
          outcome: str(attempt["outcome"], "attempt outcome"),
          providerStatus: nullable(attempt["providerStatus"], "provider status"),
          errorCode: nullable(attempt["errorCode"], "error code"),
          startedAt: str(attempt["startedAt"], "attempt start"),
          completedAt: str(attempt["completedAt"], "attempt completion"),
        };
      },
    ),
  };
}
export async function reconcilePayment(id: string): Promise<void> {
  await adminClient.request(`${API}/payments/${encodeURIComponent(id)}/reconcile`, {
    method: "POST",
    authenticated: true,
  });
}

export async function keepPaymentInManualReview(id: string, reason: string): Promise<void> {
  await adminClient.request(`${API}/payments/${encodeURIComponent(id)}/manual-review`, {
    method: "POST",
    json: { reason },
    authenticated: true,
  });
}

export async function retryPaymentFulfillment(id: string): Promise<void> {
  await adminClient.request(`${API}/payments/${encodeURIComponent(id)}/retry-fulfillment`, {
    method: "POST",
    authenticated: true,
  });
}
