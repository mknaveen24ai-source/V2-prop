import {
  subscriptionPriceHistorySchema,
  subscriptionPriceListSchema,
  type SubscriptionPrice,
  type SubscriptionPriceHistoryEntry,
} from "@propfirm/contracts/admin-operations";
import { adminClient, AdminApiError } from "./api-client";

const API = "/api/v1/admin/billing/prices";

type Schema<T> = {
  safeParse: (value: unknown) => { success: true; data: T } | { success: false };
};

function parse<T>(schema: Schema<T>, value: unknown, name: string): T {
  const result = schema.safeParse(value);
  if (!result.success)
    throw new AdminApiError(200, "INVALID_RESPONSE", `The service returned invalid ${name} data.`);
  return result.data;
}

/** GET /admin/billing/prices (PRODUCTS_READ): exactly the ten effective approved prices. */
export async function listSubscriptionPrices(signal?: AbortSignal): Promise<SubscriptionPrice[]> {
  return parse(
    subscriptionPriceListSchema,
    await adminClient.request(API, { authenticated: true, signal }),
    "subscription price",
  );
}

export async function subscriptionPriceHistory(
  plan: string,
  size: string,
  signal?: AbortSignal,
): Promise<SubscriptionPriceHistoryEntry[]> {
  return parse(
    subscriptionPriceHistorySchema,
    await adminClient.request(
      `${API}/${encodeURIComponent(plan)}/${encodeURIComponent(size)}/history`,
      { authenticated: true, signal },
    ),
    "subscription price history",
  );
}
