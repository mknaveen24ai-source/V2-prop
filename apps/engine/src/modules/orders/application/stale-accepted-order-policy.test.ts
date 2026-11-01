import { describe, expect, it } from "vitest";
import type { HydratedAcceptedOrder } from "../../runtime/domain/index.js";
import {
  STALE_ACCEPTED_MARKET_ORDER_MAX_AGE_MILLISECONDS,
  STALE_ACCEPTED_ORDER_REJECTION_CODE,
  acceptedOrderStaleBefore,
  isStaleAcceptedMarketOrder,
} from "./stale-accepted-order-policy.js";

// D-69 (founder, 2026-10-26): at Engine recovery an ACCEPTED market order older than 30 s is
// rejected with a trader-visible reason; a newer one fills. "Older than 30 s" is strict: an
// order exactly 30.000 s old is NOT older than 30 s and still fills.

const NOW = new Date("2026-09-06T12:00:30.000Z");

function order(
  acceptedAt: Date | undefined,
): Pick<HydratedAcceptedOrder, "orderType" | "acceptedAt"> {
  return { orderType: "MARKET", ...(acceptedAt === undefined ? {} : { acceptedAt }) };
}

describe("D-69 stale ACCEPTED market order policy", () => {
  it("pins the founder constants", () => {
    expect(STALE_ACCEPTED_MARKET_ORDER_MAX_AGE_MILLISECONDS).toBe(30_000);
    expect(STALE_ACCEPTED_ORDER_REJECTION_CODE).toBe("ORDER_STALE_AFTER_ENGINE_RESTART");
  });

  it.each([
    ["29.999 s old fills", 29_999, false],
    ["30.000 s old fills (not older than 30 s)", 30_000, false],
    ["30.001 s old is rejected", 30_001, true],
    ["a day old is rejected", 86_400_000, true],
    ["just accepted fills", 0, false],
  ])("%s", (_name, ageMilliseconds, stale) => {
    const acceptedAt = new Date(NOW.getTime() - ageMilliseconds);
    expect(isStaleAcceptedMarketOrder(order(acceptedAt), NOW)).toBe(stale);
  });

  it("measures age from the durable accepted time, never from hydration or restart time", () => {
    // Accepted 29.999 s before "now" fills even though the Engine process started much later.
    expect(isStaleAcceptedMarketOrder(order(new Date(NOW.getTime() - 29_999)), NOW)).toBe(false);
  });

  it("does not apply to an order without a durable accepted time (placed in this tenure)", () => {
    expect(isStaleAcceptedMarketOrder(order(undefined), NOW)).toBe(false);
  });

  it("does not apply to a future accepted time (clock skew) or an unreadable one", () => {
    expect(isStaleAcceptedMarketOrder(order(new Date(NOW.getTime() + 5_000)), NOW)).toBe(false);
    expect(isStaleAcceptedMarketOrder(order(new Date(Number.NaN)), NOW)).toBe(false);
  });

  it("derives the database cutoff with the same strict boundary", () => {
    const staleBefore = acceptedOrderStaleBefore(NOW);
    expect(staleBefore.toISOString()).toBe("2026-09-06T12:00:00.000Z");
    // created_at < staleBefore  <=>  age > 30 s
    const justOver = new Date(NOW.getTime() - 30_001);
    const exactly = new Date(NOW.getTime() - 30_000);
    expect(justOver < staleBefore).toBe(true);
    expect(exactly < staleBefore).toBe(false);
  });
});
