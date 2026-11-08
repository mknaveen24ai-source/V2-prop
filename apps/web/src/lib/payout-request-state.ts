import type { RollingPayoutBlocker } from "@propfirm/contracts/rolling-billing";
import type { PayoutEligibility } from "./account-operations-api";
import { formatCurrencyForDisplay } from "./decimal-display";

export interface PayoutRequestState {
  readonly canRequest: boolean;
  /** Why the request is unavailable; `null` when it is available. */
  readonly reason: string | null;
  /** Exact amount to prefill the request with, when the server requires a full request. */
  readonly prefilledAmount: string | null;
  /** True for the first five payouts: the amount is the server's exact eligible gross. */
  readonly amountReadOnly: boolean;
  /** Payout Proceed hold explanation (payout state and trading access are separate). */
  readonly proceedNotice: string | null;
}

const BLOCKER_TEXT: Readonly<Record<RollingPayoutBlocker, string>> = {
  PAYOUT_ACCOUNT_NOT_ACTIVE: "This funded account is not active.",
  PAYOUT_SUBSCRIPTION_NOT_ACTIVE: "Weekly coverage is not active. Renew before requesting.",
  PAYOUT_BALANCE_BELOW_ELIGIBILITY: "Eligible profit has not reached the payout threshold.",
  PAYOUT_KYC_REQUIRED: "Identity verification must be approved first.",
  PAYOUT_ACTIVE_EXISTS: "An active payout already exists for this account.",
  PAYOUT_OPEN_POSITIONS: "Close positions and remove pending orders before requesting.",
};

/** What the payout form may do. The server stays the authority; this only mirrors its answer. */
export function payoutRequestState(
  eligibility: PayoutEligibility | null,
  accountActive: boolean,
  loading: boolean,
): PayoutRequestState {
  const none: PayoutRequestState = {
    canRequest: false,
    reason: null,
    prefilledAmount: null,
    amountReadOnly: false,
    proceedNotice: null,
  };
  if (eligibility === null || loading) return none;
  if (eligibility.model === "ROLLING") {
    const hold = eligibility.proceedHold;
    const proceedNotice = hold.held
      ? `Your payout is ${(hold.payoutStatus ?? "settled").toLowerCase()}, and trading access is held until an Admin Proceed review. Payout status and trading access are separate, and a paid payout alone does not release the hold.`
      : null;
    const blocker = eligibility.blockers[0];
    let reason: string | null = null;
    if (hold.held) reason = "A payout Proceed review is required before another request.";
    else if (blocker !== undefined) reason = BLOCKER_TEXT[blocker];
    else if (!eligibility.entitled || !accountActive)
      reason = "This account is not currently eligible.";
    else if (!eligibility.balanceEligible || !eligibility.minimumMet) {
      reason = `Eligible gross profit must reach ${formatCurrencyForDisplay(eligibility.minimumGrossAmount, "USD")}.`;
    }
    const canRequest = reason === null;
    return {
      canRequest,
      reason,
      prefilledAmount: eligibility.requiresFullAmount ? eligibility.eligibleGrossAmount : null,
      amountReadOnly: eligibility.requiresFullAmount,
      proceedNotice,
    };
  }
  const canRequest =
    eligibility.paymentWindowOpen &&
    eligibility.billingAllowed &&
    eligibility.minimumMet &&
    eligibility.cycleOpen &&
    eligibility.kycApproved &&
    !eligibility.hasActivePayout &&
    eligibility.openPositionCount === 0 &&
    eligibility.pendingOrderCount === 0 &&
    accountActive;
  let legacyReason: string | null = null;
  if (!canRequest) {
    if (eligibility.hasActivePayout)
      legacyReason = "An active payout already exists for this account.";
    else if (eligibility.openPositionCount > 0 || eligibility.pendingOrderCount > 0) {
      legacyReason = "Close positions and remove pending orders before requesting.";
    } else if (!eligibility.minimumMet) {
      legacyReason = `Eligible gross profit must reach ${formatCurrencyForDisplay(eligibility.minimumGrossAmount, "USD")}.`;
    } else if (!eligibility.cycleOpen) legacyReason = "The next payout cycle has not opened yet.";
    else legacyReason = "This account is not currently eligible.";
  }
  return { ...none, canRequest, reason: legacyReason };
}
