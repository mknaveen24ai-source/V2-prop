import { describe, it, expect } from "vitest";
import {
  evaluateProceedBlockers,
  PROCEED_BLOCKER_CODES,
  type ProceedFacts,
} from "./payout-proceed-policy.js";
const facts: ProceedFacts = {
  payoutId: "p",
  payoutFundedAccountId: "f",
  lifecycleFundedAccountId: "f",
  payoutStatus: "PAID",
  payoutVersion: 1n,
  lifecycleVersion: 2n,
  expectedPayoutVersion: 1n,
  expectedLifecycleVersion: 2n,
  lifecycleState: "OPEN",
  holdId: "h",
  holdVersion: 0n,
  transferOutcomeState: "CONFIRMED",
  transferReconciliationStatus: "MATCHED",
  coverageActive: true,
  unreconciledIntentCount: 0,
  openPositionCount: 0,
  workingOrderCount: 0,
  otherActiveHoldCount: 0,
  fundedStatus: "PAYOUT_LOCKED",
  instanceStatus: "ACTIVE",
  tradingStatus: "LOCKED",
  lockReason: "PAYOUT_ACTIVE",
};
describe("Proceed V29 blockers", () => {
  it.each([
    { holdId: null },
    { lifecycleFundedAccountId: "other" },
    { payoutStatus: "PROCESSING" },
    { expectedPayoutVersion: 0n },
    { transferReconciliationStatus: "PENDING" },
    { lifecycleState: "PERMANENTLY_CLOSED" },
    { coverageActive: false },
    { unreconciledIntentCount: 1 },
    { workingOrderCount: 1 },
    { otherActiveHoldCount: 1 },
    { tradingStatus: "ACTIVE" },
  ])("PB-1..11 returns corresponding blocker", (changes) => {
    const index = [
      "holdId",
      "lifecycleFundedAccountId",
      "payoutStatus",
      "expectedPayoutVersion",
      "transferReconciliationStatus",
      "lifecycleState",
      "coverageActive",
      "unreconciledIntentCount",
      "workingOrderCount",
      "otherActiveHoldCount",
      "tradingStatus",
    ].indexOf(Object.keys(changes)[0]!);
    expect(evaluateProceedBlockers({ ...facts, ...changes })).toEqual([
      PROCEED_BLOCKER_CODES[index],
    ]);
  });
  it("PB-12 clean facts allow Proceed", () => expect(evaluateProceedBlockers(facts)).toEqual([]));
  it("PB-13 stable order deduplicates version and exposure failures", () => {
    expect(
      evaluateProceedBlockers({
        ...facts,
        expectedPayoutVersion: 0n,
        expectedLifecycleVersion: 0n,
        openPositionCount: 1,
        workingOrderCount: 1,
      }),
    ).toEqual(["PAYOUT_PROCEED_STALE_VERSION", "PAYOUT_PROCEED_EXPOSURE"]);
  });
  it("PB-14 rejected/cancelled allow no send and refuse ambiguous sends", () => {
    for (const payoutStatus of ["REJECTED", "CANCELLED"]) {
      expect(
        evaluateProceedBlockers({
          ...facts,
          payoutStatus,
          transferOutcomeState: null,
          transferReconciliationStatus: null,
        }),
      ).toEqual([]);
      for (const transferOutcomeState of ["PENDING", "UNKNOWN"])
        expect(evaluateProceedBlockers({ ...facts, payoutStatus, transferOutcomeState })).toEqual([
          "PAYOUT_PROCEED_RECONCILIATION_PENDING",
        ]);
    }
  });
});
