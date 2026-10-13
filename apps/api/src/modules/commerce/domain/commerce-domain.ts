import type { ErrorCode } from "@propfirm/contracts/errors";

export const COMMERCE_CHALLENGE_TYPES = ["ONE_STEP", "TWO_STEP", "THREE_STEP"] as const;
export const CANONICAL_ACCOUNT_SIZES = [
  "5000.00000000",
  "10000.00000000",
  "25000.00000000",
  "50000.00000000",
  "100000.00000000",
  "200000.00000000",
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
