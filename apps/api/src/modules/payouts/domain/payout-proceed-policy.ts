import type { PayoutProceedFacts } from "@propfirm/database";
export const PROCEED_BLOCKER_CODES = [
  "PAYOUT_PROCEED_NO_HOLD",
  "PAYOUT_PROCEED_LINEAGE",
  "PAYOUT_PROCEED_PAYOUT_NOT_SETTLED",
  "PAYOUT_PROCEED_STALE_VERSION",
  "PAYOUT_PROCEED_RECONCILIATION_PENDING",
  "PAYOUT_PROCEED_LIFECYCLE_NOT_OPEN",
  "PAYOUT_PROCEED_SUBSCRIPTION_NOT_ACTIVE",
  "PAYOUT_PROCEED_LIQUIDATION_PENDING",
  "PAYOUT_PROCEED_EXPOSURE",
  "PAYOUT_PROCEED_OTHER_HOLD",
  "PAYOUT_PROCEED_ACCOUNT_STATE",
] as const;
export type ProceedBlockerCode = (typeof PROCEED_BLOCKER_CODES)[number];
export interface ProceedFacts extends PayoutProceedFacts {
  expectedPayoutVersion: bigint;
  expectedLifecycleVersion: bigint;
}
export function evaluateProceedBlockers(f: ProceedFacts): readonly ProceedBlockerCode[] {
  const blocked = [
    f.holdId === null,
    f.lifecycleFundedAccountId === null || f.lifecycleFundedAccountId !== f.payoutFundedAccountId,
    !["PAID", "REJECTED", "CANCELLED"].includes(f.payoutStatus),
    f.payoutVersion !== f.expectedPayoutVersion ||
      f.lifecycleVersion !== f.expectedLifecycleVersion,
    f.payoutStatus === "PAID"
      ? f.transferOutcomeState !== "CONFIRMED" || f.transferReconciliationStatus !== "MATCHED"
      : ["PENDING", "UNKNOWN"].includes(f.transferOutcomeState ?? ""),
    f.lifecycleState !== "OPEN",
    !f.coverageActive,
    f.unreconciledIntentCount > 0,
    f.openPositionCount > 0 || f.workingOrderCount > 0,
    f.otherActiveHoldCount > 0,
    f.fundedStatus !== "PAYOUT_LOCKED" ||
      f.instanceStatus !== "ACTIVE" ||
      f.tradingStatus !== "LOCKED" ||
      f.lockReason !== "PAYOUT_ACTIVE",
  ];
  return Object.freeze(PROCEED_BLOCKER_CODES.filter((_, index) => blocked[index]));
}
