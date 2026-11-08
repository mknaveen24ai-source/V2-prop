import { adminRollingActionLive } from "./billing-capabilities-api";
import { adminClient, AdminApiError } from "./api-client";
export interface CouponTerms {
  productIds: string[];
  accountSizes: string[];
  allActiveProducts: boolean;
  purposes: string[];
  renewalStages?: string[] | undefined;
  firstPurchaseOnly: boolean;
  customerIds: string[];
}
export interface Coupon {
  id: string;
  code_display: string;
  campaign_name: string;
  description: string;
  discount_type: "PERCENTAGE" | "FIXED";
  discount_value: string;
  active: boolean;
  draft: boolean;
  /** `null` for a rolling campaign: it has no Monday period, only a redemption window. */
  weekly_period_start: string | null;
  starts_at: string;
  expires_at: string;
  global_usage_limit: string | null;
  usage_count: string;
  budget: string | null;
  terms: CouponTerms;
  version: string;
  state: string;
  created_by_admin_id: string;
  updated_by_admin_id: string | null;
  updated_at: string;
  capacity_used?: string;
  budget_used?: string;
  discounted?: string;
}
export interface CouponDraft {
  code: string;
  campaignName: string;
  description: string;
  discountType: "PERCENTAGE" | "FIXED";
  discountValue: string;
  active: boolean;
  draft: boolean;
  /** `null` for a rolling campaign (the field is omitted from the request). */
  weeklyPeriodStart: string | null;
  startsAt: string;
  expiresAt: string;
  globalUsageLimit: number | null;
  budget: string | null;
  terms: CouponTerms;
  version?: string;
  reason: string;
}
export interface CouponDetail {
  campaign: Coupon;
  state: string;
  stats: {
    pending: string;
    released: string;
    redeemed: string;
    discounted: string;
    cash: string;
    free_grants: string;
  };
}
export interface CouponCatalog {
  id: string;
  account_size: string;
  base_price: string;
  model_name: string;
}
/** Shown when the rolling coupon routes answer 404: the controller is registered only in Phase 9. */
export const ROLLING_COUPONS_NOT_LIVE =
  "Rolling coupon campaigns are available after rolling billing goes live. Nothing was saved.";

/**
 * The rolling write routes live in the rolling billing controller, which is not registered yet. A 404
 * from the route itself (any code that is not a coupon domain code) is therefore "not live yet",
 * while a `COUPON_*` 404 (for example an unknown campaign) is an ordinary failure.
 */
async function rollingRequest<T>(
  suffix: string,
  method: "POST" | "PATCH",
  json: unknown,
  proof?: string,
): Promise<T> {
  // Phase 9: the server capability read must say rolling sales are LIVE; a failed read is "not live"
  // (fail closed) and nothing is sent. The 404 mapping below stays for an unregistered route.
  if (!(await adminRollingActionLive("rollingSale")))
    throw new AdminApiError(404, "ROLLING_COUPONS_NOT_LIVE", ROLLING_COUPONS_NOT_LIVE);
  try {
    return await request<T>(suffix, method, json, proof);
  } catch (error) {
    if (
      error instanceof AdminApiError &&
      error.status === 404 &&
      !error.code?.startsWith("COUPON_")
    )
      throw new AdminApiError(404, "ROLLING_COUPONS_NOT_LIVE", ROLLING_COUPONS_NOT_LIVE);
    throw error;
  }
}

async function request<T>(
  suffix: string,
  method: "GET" | "POST" | "PATCH" = "GET",
  json?: unknown,
  proof?: string,
  signal?: AbortSignal,
): Promise<T> {
  const response = await adminClient
    .request(`/api/v1/admin/coupons${suffix}`, {
      method,
      ...(json === undefined ? {} : { json }),
      ...(proof ? { headers: { "x-admin-reauth-proof": proof } } : {}),
      ...(signal ? { signal } : {}),
    })
    .catch((error: unknown) => {
      const messages: Record<string, string> = {
        COUPON_PERIOD_IMMUTABLE:
          "A campaign's weekly period cannot change. Create a new coupon for another week.",
        COUPON_PERIOD_NOT_UPCOMING: "Choose an upcoming Monday UTC period.",
        COUPON_VERSION_CONFLICT: "This campaign changed. Reload before editing it again.",
        COUPON_CODE_IMMUTABLE:
          "A campaign code cannot change. Create a new coupon with a different code.",
        COUPON_CODE_EXISTS: "That coupon code is already in use.",
        COUPON_FREE_GRANT_APPROVAL_REQUIRED:
          "A Super Admin must approve this zero-payment campaign.",
        COUPON_LIMIT_BELOW_RESERVED:
          "The limit must cover completed redemptions and pending reservations.",
        COUPON_BUDGET_BELOW_RESERVED:
          "The budget must cover discounts already granted or reserved.",
        COUPON_PRODUCT_NOT_ELIGIBLE: "Select current active products and account sizes.",
        COUPON_CUSTOMER_NOT_FOUND: "One or more customer IDs were not found.",
      };
      if (error instanceof AdminApiError && error.code && messages[error.code])
        error.message = messages[error.code]!;
      throw error;
    });
  if (response === null || typeof response !== "object") throw new Error("Invalid coupon response");
  return response as T;
}
export const listCoupons = (page: number, search: string, state: string, signal?: AbortSignal) =>
  request<{ items: Coupon[]; page: number; nextPage: number | null; total: number }>(
    `?page=${page}&search=${encodeURIComponent(search)}${state ? `&state=${encodeURIComponent(state)}` : ""}`,
    "GET",
    undefined,
    undefined,
    signal,
  );
export const couponCatalog = (signal?: AbortSignal) =>
  request<CouponCatalog[]>("/catalog", "GET", undefined, undefined, signal);
export const couponDetail = (id: string, signal?: AbortSignal) =>
  request<CouponDetail>(`/${encodeURIComponent(id)}`, "GET", undefined, undefined, signal);
export const couponHistory = (
  id: string,
  kind: "audit" | "redemptions",
  page: number,
  signal?: AbortSignal,
) =>
  request<Record<string, unknown>[]>(
    `/${encodeURIComponent(id)}/${kind}?page=${page}`,
    "GET",
    undefined,
    undefined,
    signal,
  );
/** A rolling campaign carries no calendar period, so the key is dropped rather than sent as null. */
export const isRollingCoupon = (c: { weekly_period_start: string | null }) =>
  c.weekly_period_start === null;
/**
 * Rolling campaigns (no calendar period) are written through the rolling routes
 * (`POST /admin/coupons/rolling`, `PATCH /admin/coupons/rolling/:id`); legacy weekly campaigns keep
 * the legacy routes.
 */
export const saveCoupon = (input: CouponDraft, id?: string, proof?: string) => {
  const { weeklyPeriodStart, ...rest } = input;
  if (weeklyPeriodStart === null)
    return rollingRequest<Coupon>(
      id ? `/rolling/${encodeURIComponent(id)}` : "/rolling",
      id ? "PATCH" : "POST",
      rest,
      proof,
    );
  return request<Coupon>(
    id ? `/${encodeURIComponent(id)}` : "",
    id ? "PATCH" : "POST",
    input,
    proof,
  );
};
const randomCode = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  )
    .join("")
    .toUpperCase();
export const couponAction = (
  c: Coupon,
  action: "activate" | "deactivate" | "duplicate",
  reason: string,
  proof?: string,
) => {
  if (!isRollingCoupon(c))
    return request<Coupon>(
      `/${encodeURIComponent(c.id)}/${action}`,
      "POST",
      { version: c.version, reason },
      proof,
    );
  // A rolling campaign has no activate/deactivate/duplicate route: each is a full rolling write.
  const draft = couponDraft(c);
  draft.reason = reason;
  if (action === "duplicate") {
    draft.code = randomCode();
    draft.campaignName = `${c.campaign_name} copy`;
    draft.active = false;
    draft.draft = true;
    delete draft.version;
    return saveCoupon(draft, undefined, proof);
  }
  draft.active = action === "activate";
  draft.draft = false;
  return saveCoupon(draft, c.id, proof);
};
export function couponDraft(c: Coupon): CouponDraft {
  return {
    code: c.code_display,
    campaignName: c.campaign_name,
    description: c.description,
    discountType: c.discount_type,
    discountValue: c.discount_value,
    active: c.active,
    draft: c.draft,
    weeklyPeriodStart: c.weekly_period_start,
    startsAt: c.starts_at,
    expiresAt: c.expires_at,
    globalUsageLimit: c.global_usage_limit === null ? null : Number(c.global_usage_limit),
    budget: c.budget,
    terms: structuredClone(c.terms),
    version: c.version,
    reason: "",
  };
}
export function emptyCoupon(): CouponDraft {
  const now = new Date();
  const days = (8 - now.getUTCDay()) % 7 || 7;
  const monday = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + days);
  return {
    code: "",
    campaignName: "",
    description: "",
    discountType: "PERCENTAGE",
    discountValue: "10",
    active: false,
    draft: true,
    weeklyPeriodStart: new Date(monday).toISOString(),
    startsAt: new Date(monday - 2 * 86400000).toISOString(),
    expiresAt: new Date(monday).toISOString(),
    globalUsageLimit: null,
    budget: null,
    terms: {
      productIds: [],
      accountSizes: [],
      allActiveProducts: true,
      purposes: ["SUBSCRIPTION_PURCHASE"],
      firstPurchaseOnly: false,
      customerIds: [],
    },
    reason: "",
  };
}

/** A new rolling campaign: a redemption window on any weekday, no Monday period. */
export function emptyRollingCoupon(): CouponDraft {
  const now = new Date();
  now.setUTCSeconds(0, 0);
  return {
    ...emptyCoupon(),
    weeklyPeriodStart: null,
    startsAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 7 * 86400000).toISOString(),
    terms: {
      productIds: [],
      accountSizes: [],
      allActiveProducts: true,
      purposes: ["SUBSCRIPTION_PURCHASE", "SUBSCRIPTION_RENEWAL"],
      firstPurchaseOnly: false,
      customerIds: [],
    },
  };
}

export const estimateCoupon = async (
  input: Pick<CouponDraft, "discountType" | "discountValue" | "terms">,
  signal?: AbortSignal,
) => {
  const prices = await request<unknown>("/estimate", "POST", input, undefined, signal);
  if (
    !Array.isArray(prices) ||
    !prices.every((p: unknown) => {
      if (p === null || typeof p !== "object") return false;
      const r = p as Record<string, unknown>;
      return (
        typeof r["productId"] === "string" &&
        typeof r["free"] === "boolean" &&
        ["accountSize", "baseAmount", "discountAmount", "finalAmount"].every((k) => {
          const v = r[k];
          return typeof v === "string" && /^(?:0|[1-9]\d*)(?:\.\d{1,8})?$/.test(v);
        })
      );
    })
  )
    throw new Error(
      "The service returned an invalid coupon price preview. Retry when it is available.",
    );
  return prices as {
    productId: string;
    accountSize: string;
    baseAmount: string;
    discountAmount: string;
    finalAmount: string;
    free: boolean;
  }[];
};
