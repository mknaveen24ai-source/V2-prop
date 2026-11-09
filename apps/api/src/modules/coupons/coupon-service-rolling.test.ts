import { describe, expect, it } from "vitest";
import { rollingCouponWriteSchema } from "./coupon-service.js";

const base = {
  code: "ROLL-25",
  campaignName: "Rolling launch",
  description: "Rolling campaign without a Monday period",
  discountType: "PERCENTAGE" as const,
  discountValue: "25",
  active: true,
  draft: false,
  startsAt: "2026-11-04T09:30:00.000Z", // a Wednesday: no Monday window applies
  expiresAt: "2026-11-11T21:15:00.000Z",
  globalUsageLimit: 10,
  budget: null,
  terms: {
    productIds: [],
    accountSizes: [],
    allActiveProducts: true,
    purposes: ["SUBSCRIPTION_PURCHASE", "SUBSCRIPTION_RENEWAL"] as const,
    firstPurchaseOnly: false,
    customerIds: [],
  },
  reason: "Founder-approved rolling campaign",
};

describe("rollingCouponWriteSchema (design 4.6)", () => {
  it("accepts a campaign on any weekday with no weekly period", () => {
    expect(rollingCouponWriteSchema.safeParse(base).success).toBe(true);
  });

  it("has no weeklyPeriodStart (strict) so a Monday period cannot be smuggled in", () => {
    expect(
      rollingCouponWriteSchema.safeParse({ ...base, weeklyPeriodStart: "2026-11-09T00:00:00Z" })
        .success,
    ).toBe(false);
  });

  it.each([
    ["startsAt equal to expiresAt", { startsAt: base.expiresAt }],
    ["startsAt after expiresAt", { startsAt: "2026-11-12T00:00:00.000Z" }],
    ["a percentage below 1", { discountValue: "0.5" }],
    ["a percentage above 100", { discountValue: "100.5" }],
    ["a draft that is active", { draft: true, active: true }],
    ["a zero fixed value", { discountType: "FIXED" as const, discountValue: "0" }],
  ])("refuses %s", (_name, patch) => {
    expect(rollingCouponWriteSchema.safeParse({ ...base, ...patch }).success).toBe(false);
  });

  it("refuses the Funded unlock purpose (no free or discounted unlock path exists)", () => {
    const terms = { ...base.terms, purposes: ["FUNDED_UNLOCK"] };
    expect(rollingCouponWriteSchema.safeParse({ ...base, terms }).success).toBe(false);
  });

  it("requires products or an explicit all-products choice", () => {
    const terms = { ...base.terms, allActiveProducts: false };
    expect(rollingCouponWriteSchema.safeParse({ ...base, terms }).success).toBe(false);
  });
});
