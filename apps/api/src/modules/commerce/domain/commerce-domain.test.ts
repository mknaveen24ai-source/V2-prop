import { describe, expect, it } from "vitest";
import { ROLLING_ACCOUNT_SIZES } from "@propfirm/shared/challenge-products";
import {
  CANONICAL_ACCOUNT_SIZES,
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
  it("keeps the checkout size list equal to the approved rolling size list", () => {
    // buildProductSnapshot validates the size against the first list, then reads the approved price
    // from the second; if they drift apart a valid row would fail with an unhandled price error.
    expect([...CANONICAL_ACCOUNT_SIZES]).toEqual([...ROLLING_ACCOUNT_SIZES]);
  });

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
  // Spec 9.1 / D-73: the catalog row carries the founder-approved rolling unit price of its plan
  // and size (the version 1 price that the rolling catalog flip writes). The superseded 9..99
  // table is no longer an accepted catalog price.
  const MODEL_CODE = {
    ONE_STEP: "PROP_VENTURAS_ONE_STEP",
    TWO_STEP: "PROP_VENTURAS_TWO_STEP",
  } as const;
  const snapshotOf = (
    challengeType: "ONE_STEP" | "TWO_STEP",
    accountSize: string,
    basePrice: string,
    modelCode: string = MODEL_CODE[challengeType],
  ) =>
    buildProductSnapshot(
      {
        id: "10000000-0000-4000-8000-000000000001",
        productVersion: 1,
        challengeType,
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
        modelId: modelCode,
      },
      1,
    );

  it.each([
    ["ONE_STEP", "10000.00000000", "14.99000000"],
    ["ONE_STEP", "25000.00000000", "29.99000000"],
    ["ONE_STEP", "50000.00000000", "49.99000000"],
    ["ONE_STEP", "100000.00000000", "69.99000000"],
    ["ONE_STEP", "200000.00000000", "119.99000000"],
    ["TWO_STEP", "10000.00000000", "11.99000000"],
    ["TWO_STEP", "25000.00000000", "23.99000000"],
    ["TWO_STEP", "50000.00000000", "39.99000000"],
    ["TWO_STEP", "100000.00000000", "55.99000000"],
    ["TWO_STEP", "200000.00000000", "95.99000000"],
  ] as const)("accepts %s %s at the approved rolling price %s", (plan, accountSize, basePrice) => {
    const snapshot = snapshotOf(plan, accountSize, basePrice);
    expect(snapshot.basePrice).toBe(basePrice);
    expect(snapshot.challengeType).toBe(plan);
    expect(snapshot.modelId).toBe(MODEL_CODE[plan]);
  });

  it.each([
    // The superseded 9..99 catalog prices.
    ["ONE_STEP", "10000", "9.00000000", MODEL_CODE.ONE_STEP],
    ["ONE_STEP", "200000", "99.00000000", MODEL_CODE.ONE_STEP],
    ["TWO_STEP", "50000", "29.00000000", MODEL_CODE.TWO_STEP],
    // The other plan's approved price on this plan's row.
    ["ONE_STEP", "10000", "11.99000000", MODEL_CODE.ONE_STEP],
    ["TWO_STEP", "10000", "14.99000000", MODEL_CODE.TWO_STEP],
    // A price that differs from the approved catalog price by one unit of the eighth decimal.
    ["ONE_STEP", "50000", "49.98999999", MODEL_CODE.ONE_STEP],
    // A plan sold under the other plan's model code.
    ["ONE_STEP", "10000", "14.99000000", MODEL_CODE.TWO_STEP],
    ["TWO_STEP", "10000", "11.99000000", MODEL_CODE.ONE_STEP],
  ] as const)(
    "rejects %s %s at %s under %s as a configuration contradiction",
    (plan, accountSize, basePrice, modelCode) => {
      expect(() => snapshotOf(plan, accountSize, basePrice, modelCode)).toThrow(
        expect.objectContaining({ code: "CHALLENGE_PRODUCT_CONFIGURATION_INVALID" }),
      );
    },
  );

  it.each([
    { billingKind: "ONE_TIME" as const },
    { accountSize: "5000", basePrice: "10" },
    { accountSize: "10000", basePrice: "20" },
    { modelId: null },
    { modelRuleVersionId: null },
    { modelId: "retired-model" },
    // A plan the catalog does not sell is refused as configuration, never as an unhandled error.
    { challengeType: "INSTANT" },
  ])("rejects obsolete purchase authority %#", (change) => {
    expect(() =>
      buildProductSnapshot(
        {
          id: "10000000-0000-4000-8000-000000000001",
          productVersion: 1,
          challengeType: "ONE_STEP",
          accountSize: "10000",
          basePrice: "14.99",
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
          basePrice: "14.99",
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
    ["ACTIVE", "UNSUPPORTED_TYPE", "5000", "10", "USD"],
    ["ACTIVE", "ONE_STEP", "10000", "15", "USD"],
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
    [{ applicableChallengeTypes: ["UNSUPPORTED_TYPE"] }, "COUPON_NOT_APPLICABLE"],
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
