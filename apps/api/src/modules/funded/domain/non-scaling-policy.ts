import { decimalFromString } from "@propfirm/shared/decimal";
import { fundedError, type FundedMode } from "./funded-domain.js";
import { normalizeFundedDecimal } from "./funded-static-risk-policy.js";

export const NON_SCALING_TRADER_SPLIT_PCT = "100.00000000";
export const NON_SCALING_FIRM_SPLIT_PCT = "0.00000000";
export const NON_SCALING_MINIMUM_PAYOUT = "50.00000000";
export const NON_SCALING_PAYOUT_COOLDOWN = null;

export function nonScalingAvailableProfit(
  settledBalance: string,
  originalFundedSize: string,
): string {
  const available = decimalFromString(settledBalance).minus(decimalFromString(originalFundedSize));
  return normalizeFundedDecimal(available.isNegative() ? "0" : available.toFixed());
}

export function assertFundedResetEligible(mode: FundedMode, status: string): void {
  if (mode === "SCALING") {
    throw fundedError("FUNDED_RESET_SCALING_FORBIDDEN", "SCALING Funded accounts cannot reset");
  }
  if (status !== "FAILED") {
    throw fundedError(
      "FUNDED_RESET_NOT_ELIGIBLE",
      `Only a FAILED NON_SCALING Funded account may reset; received ${status}`,
    );
  }
}

export function fundedResetPrice(originalFundedSize: string): string {
  const original = decimalFromString(originalFundedSize);
  if (!original.isPositive()) {
    throw fundedError("FUNDED_AMOUNT_INVALID", "Original Funded size must be positive");
  }
  return normalizeFundedDecimal(original.times("0.015").toFixed());
}
