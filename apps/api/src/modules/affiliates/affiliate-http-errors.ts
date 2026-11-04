/**
 * Maps the domain errors of the affiliate and rolling billing services to public HTTP errors.
 *
 * `ApiErrorFilter` only exposes codes with a known public prefix and answers every other code with
 * `INTERNAL_ERROR`. The services use short domain codes (`DISCOUNT_VERSION_CONFLICT`,
 * `WITHDRAWAL_BELOW_MINIMUM`), so a controller translates them here: a code that is already public
 * is kept, any other gets the `AFFILIATE_` (or `BILLING_`) prefix. The status is explicit:
 * 404 for `*_NOT_FOUND`, 400 for malformed input, 409 for every state or version conflict.
 */
import { HttpException } from "@nestjs/common";
import { publicException } from "../../platform/http/api-error.filter.js";

const CODE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/;

/** Error class names whose `code` is a domain code this module may expose. */
const DOMAIN_ERRORS: ReadonlySet<string> = new Set([
  "AffiliateDiscountError",
  "CategoryPolicyError",
  "AffiliateOverrideError",
  "AffiliateWithdrawalError",
  "AffiliateAttributionError",
  "AffiliateCommissionError",
  "AffiliatePolicyError",
  "SubscriptionPriceError",
  "RollingBillingError",
  "RollingBillingRefusal",
]);

export function isPublicCode(code: string): boolean {
  return publicException(new HttpException({ code, message: "probe" }, 409)).code === code;
}

function statusFor(code: string): number {
  if (code.endsWith("_NOT_FOUND")) return 404;
  // A state or configuration that is invalid is a conflict, not malformed input.
  if (code.endsWith("STATE_INVALID") || code.endsWith("CONFIG_INVALID")) return 409;
  if (code.endsWith("KEY_REQUIRED")) return 400;
  if (code.endsWith("_INVALID") || code.endsWith("_BELOW_MINIMUM") || code.endsWith("_NOT_OFFERED"))
    return 400;
  return 409;
}

export function publicDomainCode(code: string, prefix: "AFFILIATE" | "BILLING"): string {
  return isPublicCode(code) ? code : `${prefix}_${code}`;
}

/** Returns the `HttpException` for a domain error, or the error itself when it is not one. */
export function toHttpError(
  error: unknown,
  prefix: "AFFILIATE" | "BILLING" = "AFFILIATE",
): unknown {
  if (!(error instanceof Error) || error instanceof HttpException) return error;
  const code = (error as { code?: unknown }).code;
  if (typeof code !== "string" || !CODE.test(code) || !DOMAIN_ERRORS.has(error.name)) return error;
  const missing = (error as { missing?: unknown }).missing;
  return new HttpException(
    {
      code: publicDomainCode(code, prefix),
      message: "Request could not be completed",
      ...(Array.isArray(missing) && missing.length > 0 ? { details: { missing } } : {}),
    },
    statusFor(code),
  );
}

/** The stable domain code of an error for audit evidence (never a message with secrets). */
export function errorCodeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && CODE.test(code)) return code;
  if (error instanceof Error && CODE.test(error.message)) return error.message;
  return "UNEXPECTED_ERROR";
}
