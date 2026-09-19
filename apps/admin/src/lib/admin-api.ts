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
): Promise<{ challengeExpiresAt: string }> {
  const v = object(
    await adminClient.request(`${API}/auth/login`, { method: "POST", json: { email, password } }),
    "login",
  );
  if (bool(v["twoFactorRequired"], "login") !== true) throw invalid("login");
  return { challengeExpiresAt: str(v["challengeExpiresAt"], "challenge expiry") };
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
  asset: string;
  network: string;
  expectedAssetQuantity: string | null;
  receivedAssetQuantity: string | null;
  providerStatus: string | null;
  mismatchReason: string | null;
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
    asset: str(v["asset"], "asset"),
    network: str(v["network"], "network"),
    expectedAssetQuantity: nullableDecimal(v["expectedAssetQuantity"], "expected quantity"),
    receivedAssetQuantity: nullableDecimal(v["receivedAssetQuantity"], "received quantity"),
    providerStatus: nullable(v["providerStatus"], "provider status"),
    mismatchReason: nullable(v["mismatchReason"], "mismatch reason"),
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
): Promise<PaymentPage> {
  const v = object(
    await adminClient.request(`${API}/payments/reviews?limit=${limit}&offset=${offset}`, {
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
  provider: string;
  providerReference: string | null;
  expectedUsdAmount: string;
  currency: string;
  checkoutStatus: string;
  orders: { orderId: string; status: string; finalAmount: string; currency: string }[];
  events: {
    providerEventId: string;
    eventType: string | null;
    normalizedStatus: string;
    invoiceId: string | null;
    originalDeliveryId: string | null;
    isRedelivery: boolean | null;
    manuallyMarked: boolean | null;
    overPaid: boolean | null;
    receivedAt: string;
    processedAt: string | null;
  }[];
  decision: {
    decision: string;
    adminId: string;
    reason: string;
    expectedAssetQuantity: string | null;
    receivedAssetQuantity: string | null;
    asset: string;
    network: string | null;
    createdAt: string;
  } | null;
}
function nullableBool(value: unknown, name: string): boolean | null {
  return value === null ? null : bool(value, name);
}
export async function paymentDetail(id: string, signal?: AbortSignal): Promise<PaymentDetail> {
  const v = object(
    await adminClient.request(`${API}/payments/${encodeURIComponent(id)}/review`, {
      authenticated: true,
      signal,
    }),
    "payment review",
  );
  const d = v["decision"] === null ? null : object(v["decision"], "decision");
  if (str(v["paymentId"], "payment ID") !== id) throw invalid("payment review");
  return {
    ...paymentSummary(v),
    provider: str(v["provider"], "provider"),
    providerReference: nullable(v["providerReference"], "provider reference"),
    expectedUsdAmount: decimal(v["expectedUsdAmount"], "USD amount"),
    currency: str(v["currency"], "currency"),
    checkoutStatus: str(v["checkoutStatus"], "checkout status"),
    orders: array(v["orders"], "orders", (value) => {
      const o = object(value, "order");
      return {
        orderId: str(o["orderId"], "order ID"),
        status: str(o["status"], "order status"),
        finalAmount: decimal(o["finalAmount"], "order amount"),
        currency: str(o["currency"], "order currency"),
      };
    }),
    events: array(v["events"], "events", (value) => {
      const e = object(value, "event");
      return {
        providerEventId: str(e["providerEventId"], "event ID"),
        eventType: nullable(e["eventType"], "event type"),
        normalizedStatus: str(e["normalizedStatus"], "event status"),
        invoiceId: nullable(e["invoiceId"], "invoice ID"),
        originalDeliveryId: nullable(e["originalDeliveryId"], "delivery ID"),
        isRedelivery: nullableBool(e["isRedelivery"], "redelivery"),
        manuallyMarked: nullableBool(e["manuallyMarked"], "manual mark"),
        overPaid: nullableBool(e["overPaid"], "overpayment"),
        receivedAt: str(e["receivedAt"], "received date"),
        processedAt: nullable(e["processedAt"], "processed date"),
      };
    }),
    decision:
      d === null
        ? null
        : {
            decision: str(d["decision"], "decision"),
            adminId: str(d["adminId"], "admin ID"),
            reason: str(d["reason"], "decision reason"),
            expectedAssetQuantity: nullableDecimal(d["expectedAssetQuantity"], "expected quantity"),
            receivedAssetQuantity: nullableDecimal(d["receivedAssetQuantity"], "received quantity"),
            asset: str(d["asset"], "asset"),
            network: nullable(d["network"], "network"),
            createdAt: str(d["createdAt"], "decision date"),
          },
  };
}
export interface DecisionResult {
  paymentId: string;
  status: string;
  decision: string;
  reason: string;
  decidedAt: string;
  replayed: boolean;
  fulfillment?: unknown;
}
export async function decidePayment(
  id: string,
  action: "approve" | "reject",
  reason: string,
): Promise<DecisionResult> {
  const v = object(
    await adminClient.request(`${API}/payments/${encodeURIComponent(id)}/${action}`, {
      method: "POST",
      json: { reason },
      authenticated: true,
    }),
    "payment decision",
  );
  if (
    str(v["paymentId"], "payment ID") !== id ||
    str(v["status"], "decision status") !== (action === "approve" ? "CONFIRMED" : "FAILED") ||
    str(v["decision"], "decision") !== (action === "approve" ? "APPROVED" : "REJECTED")
  ) {
    throw invalid("payment decision");
  }
  return {
    paymentId: str(v["paymentId"], "payment ID"),
    status: str(v["status"], "decision status"),
    decision: str(v["decision"], "decision"),
    reason: str(v["reason"], "reason"),
    decidedAt: str(v["decidedAt"], "decision date"),
    replayed: bool(v["replayed"], "replay status"),
    ...(v["fulfillment"] === undefined ? {} : { fulfillment: v["fulfillment"] }),
  };
}
