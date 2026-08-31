import { commerceError } from "./commerce-domain.js";

export interface AffiliateRatePolicyResult {
  readonly tierRate: string | null;
  readonly effectiveRate: string | null;
}

function qualifyingCount(value: bigint | number): bigint {
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw commerceError("AFFILIATE_COUNT_INVALID", "Qualifying purchase count is invalid");
    }
    return BigInt(value);
  }
  if (value < 0n) {
    throw commerceError("AFFILIATE_COUNT_INVALID", "Qualifying purchase count is invalid");
  }
  return value;
}

export function affiliateTierRate(
  qualifyingPurchaseCountAtRecognition: bigint | number,
): string | null {
  const count = qualifyingCount(qualifyingPurchaseCountAtRecognition);
  if (count === 0n) return null;
  if (count <= 50n) return "10.00000000";
  if (count <= 200n) return "15.00000000";
  if (count <= 500n) return "25.00000000";
  return "35.00000000";
}

export function affiliateRatePolicy(
  qualifyingPurchaseCountAtRecognition: bigint | number,
  overrideRate: string | null,
): AffiliateRatePolicyResult {
  const tierRate = affiliateTierRate(qualifyingPurchaseCountAtRecognition);
  if (tierRate === null) return Object.freeze({ tierRate: null, effectiveRate: null });
  return Object.freeze({ tierRate, effectiveRate: overrideRate ?? tierRate });
}
