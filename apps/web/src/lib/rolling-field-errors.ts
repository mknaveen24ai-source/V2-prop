import { ApiClientError } from "./api-client";
import { billingError } from "./billing-api";
import { rollingBillingMessage } from "./rolling-billing-api";

export interface RollingFieldError {
  /** The input the refusal belongs to; `null` for a general billing message. */
  readonly field: "affiliate" | "coupon" | null;
  readonly message: string;
}

/**
 * Maps a server refusal to the code input it concerns. The server decides every code outcome
 * (unknown, expired, ineligible, exclusive); the client only places the message.
 */
export function rollingFieldError(error: unknown): RollingFieldError {
  const code = error instanceof ApiClientError ? error.code : undefined;
  if (code === "AFFILIATE_CODE_INVALID") {
    return { field: "affiliate", message: "This affiliate code is not valid." };
  }
  if (code !== undefined && code.startsWith("AFFILIATE_")) {
    return { field: "affiliate", message: "This affiliate code cannot be used for this purchase." };
  }
  if (code !== undefined && code.startsWith("COUPON_")) {
    return { field: "coupon", message: billingError(error) };
  }
  return { field: null, message: rollingBillingMessage(error) };
}
