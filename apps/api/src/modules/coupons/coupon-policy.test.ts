import { describe, it, expect } from "vitest";
import {
  campaignPricing,
  campaignState,
  campaignWindowValid,
  rollingCampaignWindowValid,
  type Campaign,
} from "./coupon-policy.js";
import { couponWriteSchema } from "./coupon.schemas.js";
const now = new Date("2026-10-17T12:00Z");
const campaign = {
  id: "id",
  discount_type: "PERCENTAGE",
  discount_value: "100",
  free_grant_approved_by: "admin",
  draft: false,
  active: true,
  starts_at: null,
  expires_at: null,
  global_usage_limit: "1",
  usage_count: "0",
  budget: null,
} as Campaign;
describe("COUPON001 policy", () => {
  it.each([
    ["PERCENTAGE", "100", "0.00000000"],
    ["FIXED", "100", "0.00000000"],
    ["PERCENTAGE", "99.9999999", "0.00000001"],
    ["FIXED", "0.00000001", "8.99999999"],
  ])("prices %s %s with Decimal", (type, value, net) => {
    expect(
      campaignPricing(
        { ...campaign, discount_type: type as "PERCENTAGE" | "FIXED", discount_value: value },
        "9.00000000",
      ).finalAmount,
    ).toBe(net);
  });
  it("requires explicit free authority for a fixed discount covering the entire base", () => {
    expect(() =>
      campaignPricing(
        {
          ...campaign,
          discount_type: "FIXED",
          discount_value: "100",
          free_grant_approved_by: null,
        },
        "9",
      ),
    ).toThrow("COUPON_FREE_GRANT_NOT_APPROVED");
  });
  it.each([
    [{ draft: true }, "DRAFT"],
    [{ active: false }, "INACTIVE"],
    [{ starts_at: new Date("2026-10-18T00:00Z") }, "SCHEDULED"],
    [{ expires_at: now }, "EXPIRED"],
    [{ usage_count: "1" }, "EXHAUSTED"],
    [{}, "ACTIVE"],
  ])("derives campaign state %s", (patch, state) =>
    expect(campaignState({ ...campaign, ...patch }, now)).toBe(state),
  );
  it("counts pending reservations and exact monetary budgets", () => {
    expect(campaignState(campaign, now, "1")).toBe("EXHAUSTED");
    expect(campaignState({ ...campaign, budget: "10" }, now, "0", "10.00000000")).toBe("EXHAUSTED");
  });
  const input = {
    code: "TEST",
    campaignName: "Test",
    description: "",
    discountType: "PERCENTAGE",
    discountValue: "25",
    active: true,
    draft: false,
    weeklyPeriodStart: "2026-10-19T00:00:00Z",
    startsAt: "2026-10-17T00:00:00Z",
    expiresAt: "2026-10-19T00:00:00Z",
    globalUsageLimit: null,
    budget: null,
    terms: {
      allActiveProducts: true,
      productIds: [],
      accountSizes: [],
      purposes: ["SUBSCRIPTION_PURCHASE"],
      firstPurchaseOnly: false,
      customerIds: [],
    },
    reason: "Synthetic test",
  };
  it.each(["0", "101", "NaN", "Infinity", "1.000000001", "-1"])(
    "rejects invalid percentage %s",
    (value) =>
      expect(couponWriteSchema.safeParse({ ...input, discountValue: value }).success).toBe(false),
  );
  it("requires explicit all-active policy for empty product restrictions", () =>
    expect(
      couponWriteSchema.safeParse({ ...input, terms: { ...input.terms, allActiveProducts: false } })
        .success,
    ).toBe(false));
  it.each([
    ["2026-10-17T00:00:00Z", "2026-10-19T00:00:00Z", true],
    ["2026-10-17T12:00:00.123Z", "2026-10-18T12:00:00.456Z", true],
    ["2026-10-16T23:59:59.999Z", "2026-10-19T00:00:00Z", false],
    ["2026-10-17T00:00:00Z", "2026-10-19T00:00:00.001Z", false],
    ["2026-10-18T12:00:00Z", "2026-10-18T12:00:00Z", false],
  ])("confines the redemption window %s to %s", (startsAt, expiresAt, valid) => {
    expect(couponWriteSchema.safeParse({ ...input, startsAt, expiresAt }).success).toBe(valid);
  });
  it.each(["2026-10-18T00:00:00Z", "2026-10-19T00:00:00.001Z", "2026-10-20T00:00:00Z"])(
    "rejects non-Monday-midnight period %s",
    (weeklyPeriodStart) => {
      expect(couponWriteSchema.safeParse({ ...input, weeklyPeriodStart }).success).toBe(false);
    },
  );
  it.each(["eligiblePeriods", "durationEndsAt", "perCustomerLimit"])(
    "rejects removed term %s",
    (key) => {
      expect(
        couponWriteSchema.safeParse({ ...input, terms: { ...input.terms, [key]: 2 } }).success,
      ).toBe(false);
    },
  );
  it("rejects an unset or cross-week redemption window and sub-one percentages", () => {
    expect(couponWriteSchema.safeParse({ ...input, startsAt: null }).success).toBe(false);
    expect(
      couponWriteSchema.safeParse({ ...input, expiresAt: "2026-10-26T00:00:00Z" }).success,
    ).toBe(false);
    expect(couponWriteSchema.safeParse({ ...input, discountValue: "0.5" }).success).toBe(false);
  });
});

describe("rolling campaign window (no Monday window, design 4.1)", () => {
  const starts = new Date("2026-11-04T00:00:00.000Z");
  const expires = new Date("2026-11-11T00:00:00.000Z");
  it.each([
    ["2026-11-04T00:00:00.000Z", true],
    ["2026-11-04T00:00:00.001Z", true],
    ["2026-11-07T13:14:15.000Z", true],
    ["2026-11-10T23:59:59.999Z", true],
    ["2026-11-03T23:59:59.999Z", false],
    ["2026-11-11T00:00:00.000Z", false],
    ["2026-11-12T00:00:00.000Z", false],
  ])("redeems at %s: %s (half-open, any weekday)", (at, valid) => {
    expect(rollingCampaignWindowValid(new Date(at), starts, expires)).toBe(valid);
  });
  it("needs a complete, finite window", () => {
    expect(rollingCampaignWindowValid(starts, null, expires)).toBe(false);
    expect(rollingCampaignWindowValid(starts, starts, null)).toBe(false);
    expect(rollingCampaignWindowValid(new Date(Number.NaN), starts, expires)).toBe(false);
    expect(rollingCampaignWindowValid(starts, new Date(Number.NaN), expires)).toBe(false);
    expect(rollingCampaignWindowValid(starts, starts, new Date(Number.NaN))).toBe(false);
    expect(rollingCampaignWindowValid(starts, starts, starts)).toBe(false);
  });
  it("leaves the legacy Monday window unchanged", () => {
    const monday = new Date("2026-10-19T00:00:00Z");
    expect(
      campaignWindowValid(
        monday,
        new Date("2026-10-17T00:00:00Z"),
        new Date("2026-10-19T00:00:00Z"),
      ),
    ).toBe(true);
    expect(
      campaignWindowValid(
        new Date("2026-10-20T00:00:00Z"),
        new Date("2026-10-17T00:00:00Z"),
        new Date("2026-10-19T00:00:00Z"),
      ),
    ).toBe(false);
  });
  it("still needs explicit approval for a free grant (campaignPricing unchanged)", () => {
    expect(() =>
      campaignPricing(
        {
          ...campaign,
          discount_type: "PERCENTAGE",
          discount_value: "100",
          free_grant_approved_by: null,
        },
        "14.99000000",
      ),
    ).toThrow("COUPON_FREE_GRANT_NOT_APPROVED");
  });
});
