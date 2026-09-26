import type { ErrorCode } from "@propfirm/contracts/errors";

export const COMMERCE_CHALLENGE_TYPES = ["ONE_STEP", "TWO_STEP", "THREE_STEP"] as const;
export const CANONICAL_ACCOUNT_SIZES = [
  "1000.00000000",
  "2000.00000000",
  "4000.00000000",
  "5000.00000000",
  "8000.00000000",
  "10000.00000000",
  "16000.00000000",
  "32000.00000000",
  "64000.00000000",
  "128000.00000000",
  "256000.00000000",
  "512000.00000000",
] as const;

export type CommerceChallengeType = (typeof COMMERCE_CHALLENGE_TYPES)[number];
export type PromotionType = "NONE" | "COUPON" | "AFFILIATE";

export class CommerceDomainError extends Error {
  override readonly name = "CommerceDomainError";

  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export function commerceError(code: string, message: string): CommerceDomainError {
  return new CommerceDomainError(code as ErrorCode, message);
}

export function normalizePromotionCode(value: string): string {
  const normalized = value.trim().toUpperCase();
  if (normalized.length === 0) {
    throw commerceError("PROMOTION_CODE_REQUIRED", "Promotion code is required");
  }
  return normalized;
}
