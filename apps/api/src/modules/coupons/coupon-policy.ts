import type { CouponCampaignTerms } from "@propfirm/database";
import { decimalFromString } from "@propfirm/shared/decimal";
import { calculateCouponPricing } from "../commerce/domain/order-pricing.js";
export interface Campaign extends Record<string, unknown> {
  id: string;
  code_normalized: string;
  code_display: string;
  campaign_name: string;
  description: string;
  discount_type: "PERCENTAGE" | "FIXED";
  discount_value: string;
  active: boolean;
  draft: boolean;
  weekly_period_start: Date;
  starts_at: Date | null;
  expires_at: Date | null;
  global_usage_limit: string | null;
  usage_count: string;
  version: string;
  terms: CouponCampaignTerms | null;
  budget: string | null;
  free_grant_approved_by: string | null;
}
export function campaignState(
  c: Campaign,
  now: Date,
  capacityUsed = c.usage_count,
  budgetUsed = "0",
) {
  if (c.draft) return "DRAFT";
  if (!c.active) return "INACTIVE";
  if (c.expires_at && now >= c.expires_at) return "EXPIRED";
  if (c.starts_at && now < c.starts_at) return "SCHEDULED";
  if (
    (c.global_usage_limit !== null && BigInt(capacityUsed) >= BigInt(c.global_usage_limit)) ||
    (c.budget !== null && decimalFromString(budgetUsed).gte(c.budget))
  )
    return "EXHAUSTED";
  return "ACTIVE";
}
export function campaignPricing(c: Campaign, base: string) {
  const p = calculateCouponPricing(base, c.discount_type, c.discount_value);
  if (decimalFromString(p.discountAmount).lte(0)) throw new Error("COUPON_DISCOUNT_TOO_SMALL");
  if (p.finalAmount === "0.00000000" && !c.free_grant_approved_by)
    throw new Error("COUPON_FREE_GRANT_NOT_APPROVED");
  return p;
}

/** One authoritative Monday period; redemption is half-open within the prior UTC weekend. */
export function campaignWindowValid(period: Date, start: Date, end: Date): boolean {
  const monday = Date.UTC(period.getUTCFullYear(), period.getUTCMonth(), period.getUTCDate());
  return (
    Number.isFinite(period.getTime()) &&
    period.getUTCDay() === 1 &&
    period.getTime() === monday &&
    Number.isFinite(start.getTime()) &&
    Number.isFinite(end.getTime()) &&
    start.getTime() >= monday - 2 * 86400000 &&
    start < end &&
    end <= period
  );
}

/**
 * Rolling campaign redemption window (no Monday period): half-open `startsAt <= at < expiresAt`.
 * An unset bound or a non-finite instant is never valid (a rolling campaign needs a complete row).
 */
export function rollingCampaignWindowValid(
  at: Date,
  startsAt: Date | null,
  expiresAt: Date | null,
): boolean {
  if (startsAt === null || expiresAt === null) return false;
  const instant = at.getTime();
  const start = startsAt.getTime();
  const end = expiresAt.getTime();
  return (
    Number.isFinite(instant) &&
    Number.isFinite(start) &&
    Number.isFinite(end) &&
    start <= instant &&
    instant < end
  );
}
