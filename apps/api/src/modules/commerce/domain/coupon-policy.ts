import type { CommerceChallengeType } from "./commerce-domain.js";
import { commerceError } from "./commerce-domain.js";
import { decimalFromString } from "@propfirm/shared/decimal";
import { monetaryAmount } from "./order-pricing.js";

export interface CouponPolicyInput {
  readonly active: boolean;
  readonly startsAt: Date | null;
  readonly expiresAt: Date | null;
  readonly globalUsageLimit: bigint | null;
  readonly usageCount: bigint;
  readonly reusePolicy: "ONE_TIME_PER_USER" | "REUSABLE";
  readonly minimumPurchaseAmount: string | null;
  readonly applicableChallengeTypes: readonly string[];
  readonly applicableAccountSizes: readonly string[];
  readonly challengeType: CommerceChallengeType;
  readonly accountSize: string;
  readonly baseAmount: string;
  readonly alreadyRedeemedByUser: boolean;
  readonly evaluatedAt: Date;
}

export function assertCouponApplicable(input: CouponPolicyInput): void {
  if (!input.active) throw commerceError("COUPON_INACTIVE", "Coupon is inactive");
  if (input.startsAt !== null && input.evaluatedAt < input.startsAt) {
    throw commerceError("COUPON_NOT_STARTED", "Coupon validity has not started");
  }
  if (input.expiresAt !== null && input.evaluatedAt >= input.expiresAt) {
    throw commerceError("COUPON_EXPIRED", "Coupon has expired");
  }
  if (!input.applicableChallengeTypes.includes(input.challengeType)) {
    throw commerceError("COUPON_NOT_APPLICABLE", "Coupon does not apply to this Challenge type");
  }
  const accountSize = monetaryAmount(input.accountSize);
  if (!input.applicableAccountSizes.some((value) => monetaryAmount(value) === accountSize)) {
    throw commerceError("COUPON_NOT_APPLICABLE", "Coupon does not apply to this account size");
  }
  if (
    input.minimumPurchaseAmount !== null &&
    decimalFromString(monetaryAmount(input.baseAmount)).lessThan(
      decimalFromString(monetaryAmount(input.minimumPurchaseAmount)),
    )
  ) {
    throw commerceError("COUPON_MINIMUM_NOT_MET", "Coupon minimum purchase amount is not met");
  }
  if (input.reusePolicy === "ONE_TIME_PER_USER" && input.alreadyRedeemedByUser) {
    throw commerceError("COUPON_ALREADY_REDEEMED", "Coupon may only be used once per user");
  }
  if (input.globalUsageLimit !== null && input.usageCount >= input.globalUsageLimit) {
    throw commerceError("COUPON_USAGE_EXCEEDED", "Coupon global usage limit is exhausted");
  }
}
