import { describe, expect, it } from "vitest";
import {
  affiliateRatePolicy,
  affiliateTierRate,
  assertPaymentAuthorizesPaidOrder,
  assertCouponApplicable,
  buildProductSnapshot,
  calculateCouponPricing,
  checkoutPricing,
  assertCheckoutCapacity,
  maxPurchasableNow,
  normalizePromotionCode,
} from "./index.js";

const NOW = new Date("2026-08-31T10:00:00.000Z");
const RULES = { dailyLossPercent: "2.00000000", maxDrawdownPercent: "4.00000000" };

describe("Commerce code and Decimal pricing policies", () => {
  it("normalizes promotion codes with trim plus uppercase", () => {
    expect(normalizePromotionCode(" welcome25 ")).toBe("WELCOME25");
    expect(normalizePromotionCode("WELCOME25")).toBe("WELCOME25");
  });

  it.each([
    ["PERCENTAGE", "25", "100", "25.00000000", "75.00000000"],
    ["PERCENTAGE", "100", "100", "100.00000000", "0.00000000"],
    ["FIXED", "30", "100", "30.00000000", "70.00000000"],
    ["FIXED", "130", "100", "100.00000000", "0.00000000"],
    ["PERCENTAGE", "33.333333335", "3", "1.00000000", "2.00000000"],
  ] as const)(
    "%s discount %s on %s",
    (discountType, discountValue, base, discountAmount, finalAmount) => {
      expect(calculateCouponPricing(base, discountType, discountValue)).toEqual({
        baseAmount: `${base}.00000000`,
        discountAmount,
        finalAmount,
      });
    },
  );
});

describe("Challenge product authority", () => {
  it.each([
    ["10000.00000000", "9.00000000"],
    ["25000.00000000", "19.00000000"],
    ["50000.00000000", "29.00000000"],
    ["100000.00000000", "49.00000000"],
    ["200000.00000000", "99.00000000"],
  ])("accepts Prop Venturas %s at %s", (accountSize, basePrice) => {
    expect(
      buildProductSnapshot(
        {
          id: "10000000-0000-4000-8000-000000000001",
          productVersion: 1,
          challengeType: "ONE_STEP",
          accountSize,
          basePrice,
          currency: "USD",
          status: "ACTIVE",
          billingKind: "WEEKLY",
          modelId: "20000000-0000-4000-8000-000000000001",
          modelRuleVersionId: "30000000-0000-4000-8000-000000000001",
        },
        {
          challengeModelId: "20000000-0000-4000-8000-000000000001",
          modelRuleVersionId: "30000000-0000-4000-8000-000000000001",
          modelId: "PROP_VENTURAS_ONE_STEP",
        },
        1,
      ).basePrice,
    ).toBe(basePrice);
  });

  it.each([
    { billingKind: "ONE_TIME" as const },
    { accountSize: "5000", basePrice: "10" },
    { accountSize: "10000", basePrice: "20" },
    { modelId: null },
    { modelRuleVersionId: null },
    { modelId: "retired-model" },
  ])("rejects obsolete purchase authority %#", (change) => {
    expect(() =>
      buildProductSnapshot(
        {
          id: "10000000-0000-4000-8000-000000000001",
          productVersion: 1,
          challengeType: "ONE_STEP",
          accountSize: "10000",
          basePrice: "9",
          currency: "USD",
          status: "ACTIVE",
          billingKind: "WEEKLY",
          modelId: "20000000-0000-4000-8000-000000000001",
          modelRuleVersionId: "30000000-0000-4000-8000-000000000001",
          ...change,
        },
        {
          challengeModelId: "20000000-0000-4000-8000-000000000001",
          modelRuleVersionId: "30000000-0000-4000-8000-000000000001",
          modelId: "PROP_VENTURAS_ONE_STEP",
        },
        1,
      ),
    ).toThrow();
  });

  it("rejects a product without weekly billing provenance", () => {
    expect(() =>
      buildProductSnapshot(
        {
          id: "10000000-0000-4000-8000-000000000001",
          productVersion: 1,
          challengeType: "ONE_STEP",
          accountSize: "10000",
          basePrice: "9",
          currency: "USD",
          status: "ACTIVE",
        },
        RULES,
        1,
      ),
    ).toThrow();
  });

  it.each([
    ["INACTIVE", "ONE_STEP", "1000", "1", "USD"],
    ["RETIRED", "ONE_STEP", "1000", "1", "USD"],
    ["ACTIVE", "TWO_STEP", "5000", "10", "USD"],
    ["ACTIVE", "THREE_STEP", "5000", "10", "USD"],
    ["ACTIVE", "ONE_STEP", "10000", "15", "USD"],
    ["ACTIVE", "INSTANT_FUNDING", "1000", "1", "USD"],
    ["ACTIVE", "ONE_STEP", "6000", "6", "USD"],
    ["ACTIVE", "ONE_STEP", "1000", "2", "USD"],
    ["ACTIVE", "ONE_STEP", "1000", "1", "EUR"],
  ])(
    "rejects invalid product configuration %#",
    (status, challengeType, accountSize, price, currency) => {
      expect(() =>
        buildProductSnapshot(
          {
            id: "10000000-0000-4000-8000-000000000001",
            productVersion: 1,
            challengeType,
            accountSize,
            basePrice: price,
            currency,
            status,
            billingKind: "WEEKLY",
          },
          RULES,
          1,
        ),
      ).toThrow();
    },
  );
});

describe("Coupon applicability", () => {
  const valid = {
    active: true,
    startsAt: new Date("2026-08-01T00:00:00.000Z"),
    expiresAt: new Date("2026-09-01T00:00:00.000Z"),
    globalUsageLimit: 10n,
    usageCount: 9n,
    reusePolicy: "ONE_TIME_PER_USER" as const,
    minimumPurchaseAmount: "10",
    applicableChallengeTypes: ["ONE_STEP"],
    applicableAccountSizes: ["16000"],
    challengeType: "ONE_STEP" as const,
    accountSize: "16000",
    baseAmount: "16",
    alreadyRedeemedByUser: false,
    evaluatedAt: NOW,
  };

  it("accepts a fully applicable coupon", () => {
    expect(() => assertCouponApplicable(valid)).not.toThrow();
  });

  it.each([
    [{ active: false }, "COUPON_INACTIVE"],
    [{ startsAt: new Date("2026-09-01T00:00:00.000Z") }, "COUPON_NOT_STARTED"],
    [{ expiresAt: NOW }, "COUPON_EXPIRED"],
    [{ applicableChallengeTypes: ["TWO_STEP"] }, "COUPON_NOT_APPLICABLE"],
    [{ applicableAccountSizes: ["32000"] }, "COUPON_NOT_APPLICABLE"],
    [{ minimumPurchaseAmount: "17" }, "COUPON_MINIMUM_NOT_MET"],
    [{ alreadyRedeemedByUser: true }, "COUPON_ALREADY_REDEEMED"],
    [{ usageCount: 10n }, "COUPON_USAGE_EXCEEDED"],
  ] as const)("rejects invalid coupon policy %#", (change, code) => {
    try {
      assertCouponApplicable({ ...valid, ...change });
      throw new Error("Expected coupon rejection");
    } catch (error: unknown) {
      expect(error).toMatchObject({ code });
    }
  });

  it("allows repeated use for REUSABLE subject to the global limit", () => {
    expect(() =>
      assertCouponApplicable({ ...valid, reusePolicy: "REUSABLE", alreadyRedeemedByUser: true }),
    ).not.toThrow();
  });

  it("calculates bundle totals from Decimal unit amounts", () => {
    expect(checkoutPricing(calculateCouponPricing("16", "PERCENTAGE", "25"), 3)).toEqual({
      unitBaseAmount: "16.00000000",
      unitDiscountAmount: "4.00000000",
      unitFinalAmount: "12.00000000",
      baseAmount: "48.00000000",
      discountAmount: "12.00000000",
      finalAmount: "36.00000000",
    });
  });
});

describe("Checkout capacity policy", () => {
  const facts = {
    challengeCap: 5,
    fundedCap: 3,
    openChallengeCount: 2,
    reservedChallengeSlots: 1,
    activeFundedCount: 1,
  };

  it("takes the minimum of product, Challenge, and Funded availability", () => {
    expect(maxPurchasableNow(facts)).toBe(2);
    expect(() => assertCheckoutCapacity(2, facts)).not.toThrow();
    expect(() => assertCheckoutCapacity(3, facts)).toThrow();
  });

  it.each([0, -1, 1.5, 11])("rejects invalid quantity %s", (quantity) => {
    expect(() => assertCheckoutCapacity(quantity, facts)).toThrow();
  });
});

describe("Affiliate tier policy", () => {
  it.each([
    [0, null],
    [1, "10.00000000"],
    [50, "10.00000000"],
    [51, "15.00000000"],
    [200, "15.00000000"],
    [201, "25.00000000"],
    [500, "25.00000000"],
    [501, "35.00000000"],
  ])("maps count %i to %s", (count, expected) => {
    expect(affiliateTierRate(count)).toBe(expected);
  });

  it("uses an Admin override as a full replacement", () => {
    expect(affiliateRatePolicy(51, "22.00000000")).toEqual({
      tierRate: "15.00000000",
      effectiveRate: "22.00000000",
    });
  });
});

describe("Paid-order authority policy", () => {
  const orderId = "50000000-0000-4000-8000-000000000001";

  it.each([undefined, "DETECTED", "CONFIRMING", "MISMATCH_REVIEW"])(
    "rejects non-confirmed authority %s",
    (status) => {
      expect(() =>
        assertPaymentAuthorizesPaidOrder(
          status === undefined
            ? undefined
            : { status, purpose: "CHALLENGE_PURCHASE", challengeCheckoutId: orderId },
          orderId,
        ),
      ).toThrow();
    },
  );

  it("rejects a wrong purpose or wrong order", () => {
    expect(() =>
      assertPaymentAuthorizesPaidOrder(
        { status: "CONFIRMED", purpose: "FUNDED_RESET", challengeCheckoutId: null },
        orderId,
      ),
    ).toThrow();
    expect(() =>
      assertPaymentAuthorizesPaidOrder(
        { status: "CONFIRMED", purpose: "CHALLENGE_PURCHASE", challengeCheckoutId: "other" },
        orderId,
      ),
    ).toThrow();
  });

  it("accepts only matching CONFIRMED CHALLENGE_PURCHASE evidence", () => {
    expect(() =>
      assertPaymentAuthorizesPaidOrder(
        { status: "CONFIRMED", purpose: "CHALLENGE_PURCHASE", challengeCheckoutId: orderId },
        orderId,
      ),
    ).not.toThrow();
  });
});
