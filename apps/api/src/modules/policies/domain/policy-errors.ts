import type { ErrorCode } from "@propfirm/contracts/errors";

/** L-03 failures. `POLICY_` is an allowed public error-code prefix. */
export class PolicyError extends Error {
  override readonly name = "PolicyError";

  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export function policyError(code: string, message: string): PolicyError {
  return new PolicyError(code as ErrorCode, message);
}

/** Re-acceptance (D-09): `GET /me/policies` lists what is outstanding for the blocking dialog. */
export function acceptanceRequired(): PolicyError {
  return policyError(
    "POLICY_ACCEPTANCE_REQUIRED",
    "Updated terms must be accepted before you can continue.",
  );
}

/** D-49: checkout needs the single Terms + Refund Policy + Risk Disclosure confirmation. */
export function checkoutAcceptanceRequired(): PolicyError {
  return policyError(
    "POLICY_CHECKOUT_ACCEPTANCE_REQUIRED",
    "Accept the Terms, the Refund Policy and the Risk Disclosure to continue.",
  );
}
