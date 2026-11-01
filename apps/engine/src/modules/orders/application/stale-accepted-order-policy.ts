import type { HydratedAcceptedOrder } from "../../runtime/domain/index.js";

/**
 * D-69 (founder answer 2026-10-26, "Reject if older than 30 s"): after an Engine restart, an
 * ACCEPTED market order that has been waiting longer than 30 s is rejected with a trader-visible
 * reason instead of filling at the first post-restart quote. Newer orders fill as before.
 *
 * - Age runs from the DURABLE accepted time (`orders.created_at`, written in the same
 *   transaction that stores the ACCEPTED row), never from process or hydration time.
 * - "Older than 30 s" is strict: exactly 30.000 s still fills, 30.001 s is rejected.
 * - Only hydrated orders carry `acceptedAt`. An order placed in this tenure has none and is
 *   not subject to the rule (it is not "at recovery").
 * - Unknown or future ages (missing, unreadable, clock skew) never make an order stale in
 *   memory; the database cutoff in the rejecting UPDATE is the final authority either way.
 */
export const STALE_ACCEPTED_MARKET_ORDER_MAX_AGE_MILLISECONDS = 30_000;

/** Stored in `orders.rejection_code`; the trader orders table shows it next to status REJECTED. */
export const STALE_ACCEPTED_ORDER_REJECTION_CODE = "ORDER_STALE_AFTER_ENGINE_RESTART";

export function isStaleAcceptedMarketOrder(
  order: Pick<HydratedAcceptedOrder, "orderType" | "acceptedAt">,
  now: Date,
): boolean {
  if (order.orderType !== "MARKET" || order.acceptedAt === undefined) return false;
  const age = now.getTime() - order.acceptedAt.getTime();
  return Number.isFinite(age) && age > STALE_ACCEPTED_MARKET_ORDER_MAX_AGE_MILLISECONDS;
}

/** `orders.created_at < staleBefore` holds exactly when the order is older than the limit. */
export function acceptedOrderStaleBefore(now: Date): Date {
  return new Date(now.getTime() - STALE_ACCEPTED_MARKET_ORDER_MAX_AGE_MILLISECONDS);
}
