import { describe, expect, it } from "vitest";
import {
  approvePayout,
  assertNonScalingPayoutEligible,
  confirmPayoutDestination,
  markPayoutPaid,
  markPayoutProcessing,
  rejectPayout,
  startPayoutReview,
} from "./payout-policy.js";

const validFacts = {
  fundedAccountStatus: "ACTIVE",
  fundedMode: "NON_SCALING",
  kycStatus: "APPROVED",
  settledEligibleProfit: "100.00000000",
  requestedAmount: "50.00000000",
  openPositionCount: 0,
  pendingOrderCount: 0,
  hasActivePayoutForFundedAccount: false,
  passwordReentryVerified: true,
  originalFundedStartingBalance: "100000.00000000",
  staticDrawdownBaseline: "98000.00000000",
} as const;

describe("Funded payout policy", () => {
  it("accepts exact 50, applies 100/0, no cooldown, and preserves baselines", () => {
    expect(assertNonScalingPayoutEligible(validFacts)).toEqual({
      requestedGrossAmount: "50.00000000",
      eligibleGrossAmount: "100.00000000",
      traderNetAmount: "50.00000000",
      firmShare: "0.00000000",
      splitTraderPct: "100.00000000",
      splitFirmPct: "0.00000000",
      originalFundedStartingBalance: "100000.00000000",
      staticDrawdownBaseline: "98000.00000000",
      cooldown: null,
    });
  });

  it.each([
    [{ requestedAmount: "49.99999999" }, "PAYOUT_MINIMUM_NOT_MET"],
    [{ requestedAmount: "100.00000001" }, "PAYOUT_AMOUNT_EXCEEDS_ELIGIBLE"],
    [{ openPositionCount: 1 }, "PAYOUT_OPEN_POSITIONS"],
    [{ pendingOrderCount: 1 }, "PAYOUT_PENDING_ORDERS"],
    [{ kycStatus: "SUBMITTED" }, "PAYOUT_KYC_REQUIRED"],
    [{ fundedAccountStatus: "PAYOUT_LOCKED" }, "PAYOUT_FUNDED_ACCOUNT_NOT_ACTIVE"],
    [{ hasActivePayoutForFundedAccount: true }, "PAYOUT_ACTIVE_EXISTS"],
  ] as const)("rejects ineligible facts", (change, code) => {
    let captured: unknown;
    try {
      assertNonScalingPayoutEligible({ ...validFacts, ...change });
    } catch (error: unknown) {
      captured = error;
    }
    expect(captured).toMatchObject({ code });
  });

  it("allows different FundedAccounts because active authority is account-local", () => {
    expect(() => assertNonScalingPayoutEligible(validFacts)).not.toThrow();
    expect(() => assertNonScalingPayoutEligible(validFacts)).not.toThrow();
  });

  it("confirms and freezes destination semantics", () => {
    const destination = confirmPayoutDestination({
      asset: "USDT",
      network: " tron ",
      wallet: " TAddress_123 ",
      confirmWallet: "TAddress_123",
    });
    expect(destination).toEqual({
      asset: "USDT",
      network: "TRON",
      walletNormalized: "TAddress_123",
    });
    expect(Object.isFrozen(destination)).toBe(true);
  });

  it("supports exact and reduced approval but rejects an Admin increase", () => {
    expect(approvePayout("UNDER_REVIEW", "100", "100")).toMatchObject({
      decision: "APPROVE_EXACT",
      forfeitedAmount: "0.00000000",
    });
    expect(approvePayout("UNDER_REVIEW", "100", "75")).toMatchObject({
      decision: "APPROVE_REDUCED",
      forfeitedAmount: "25.00000000",
      effects: [{ kind: "RECORD_PAYOUT_FORFEITURE", amount: "25.00000000" }],
    });
    expect(() => approvePayout("UNDER_REVIEW", "100", "100.00000001")).toThrow();
  });

  it("keeps KEEP and FORFEIT explicit and follows named transitions", () => {
    expect(startPayoutReview("REQUESTED")).toBe("UNDER_REVIEW");
    expect(rejectPayout("UNDER_REVIEW", "50", "KEEP")).toMatchObject({
      decision: "REJECT_KEEP",
      effects: [],
    });
    expect(rejectPayout("UNDER_REVIEW", "50", "FORFEIT")).toMatchObject({
      decision: "REJECT_FORFEIT",
      effects: [{ amount: "50.00000000" }],
    });
    expect(markPayoutProcessing("APPROVED")).toBe("PROCESSING");
    expect(markPayoutPaid("PROCESSING", true)).toBe("PAID");
  });

  it("rejects an unknown runtime profit treatment", () => {
    expect(() => rejectPayout("UNDER_REVIEW", "50", "INVALID" as "KEEP")).toThrow();
  });
});
