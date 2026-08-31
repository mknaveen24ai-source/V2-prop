import { decimalFromString, type DecimalValue } from "@propfirm/shared/decimal";
import { commerceError } from "./commerce-domain.js";

const MONEY_SCALE = 8;
const ROUND_HALF_UP = 4;
const ONE_HUNDRED = decimalFromString("100");

function rounded(value: DecimalValue): DecimalValue {
  return value.toDecimalPlaces(MONEY_SCALE, ROUND_HALF_UP);
}

export function monetaryAmount(value: string): string {
  const amount = rounded(decimalFromString(value));
  if (amount.isNegative()) {
    throw commerceError("INVALID_MONETARY_AMOUNT", "Monetary amount cannot be negative");
  }
  return amount.toFixed(MONEY_SCALE);
}

export interface OrderPricing {
  readonly baseAmount: string;
  readonly discountAmount: string;
  readonly finalAmount: string;
}

export function priceWithoutDiscount(baseAmount: string): OrderPricing {
  const base = monetaryAmount(baseAmount);
  return Object.freeze({ baseAmount: base, discountAmount: "0.00000000", finalAmount: base });
}

export function calculateCouponPricing(
  baseAmount: string,
  discountType: "PERCENTAGE" | "FIXED",
  discountValue: string,
): OrderPricing {
  const base = rounded(decimalFromString(baseAmount));
  const configuredDiscount = decimalFromString(discountValue);
  if (base.isNegative() || configuredDiscount.isNegative()) {
    throw commerceError("INVALID_MONETARY_AMOUNT", "Coupon pricing values cannot be negative");
  }

  const rawDiscount =
    discountType === "PERCENTAGE"
      ? base.times(configuredDiscount).dividedBy(ONE_HUNDRED)
      : configuredDiscount;
  const effectiveDiscount = rounded(minDecimal(rawDiscount, base));
  const finalAmount = rounded(base.minus(effectiveDiscount));
  return Object.freeze({
    baseAmount: base.toFixed(MONEY_SCALE),
    discountAmount: effectiveDiscount.toFixed(MONEY_SCALE),
    finalAmount: finalAmount.toFixed(MONEY_SCALE),
  });
}

function minDecimal(left: DecimalValue, right: DecimalValue): DecimalValue {
  return left.lessThan(right) ? left : right;
}
