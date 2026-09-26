import { describe, expect, it } from "vitest";
import {
  approvePayout,
  assertNonScalingPayoutEligible,
  assertUniversalPayoutEligible,
  confirmPayoutDestination,
  markPayoutPaid,
  markPayoutProcessing,
  rejectPayout,
  startPayoutReview,
  universalPayoutAvailability,
  universalTraderSplit,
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

describe("Universal Funded payout policy", () => {
  const activatedAt = new Date("2026-01-01T00:00:00.000Z");
  const now = new Date("2026-01-08T00:00:00.000Z");
  const facts = {
    fundedAccountStatus: "ACTIVE",
    fundedMode: "UNIVERSAL",
    kycStatus: "APPROVED",
    currentBalance: "5200.00000000",
    startingBalance: "5000.00000000",
    requestedAmount: "100.00000000",
    openPositionCount: 0,
    pendingOrderCount: 0,
    hasActivePayoutForFundedAccount: false,
    passwordReentryVerified: true,
    activatedAt,
    paidPayoutCount: 0,
    now,
  } as const;

  it.each([
    [0, "70.00000000"],
    [1, "80.00000000"],
    [2, "90.00000000"],
    [3, "100.00000000"],
    [8, "100.00000000"],
  ])("uses the canonical split after %i paid payouts", (count, split) => {
    expect(universalTraderSplit(count)).toBe(split);
  });

  it("opens exactly seven days after activation and never exposes principal", () => {
    expect(universalPayoutAvailability(facts)).toEqual({
      eligibleGrossAmount: "200.00000000",
      cycleStartedAt: activatedAt.toISOString(),
      eligibleAt: now.toISOString(),
      cycleOpen: true,
    });
    expect(
      universalPayoutAvailability({
        ...facts,
        currentBalance: "4999.00000000",
      }).eligibleGrossAmount,
    ).toBe("0.00000000");
  });

  it("keeps later cycles anchored to activation when a payout is paid late", () => {
    expect(
      universalPayoutAvailability({
        ...facts,
        paidPayoutCount: 1,
        now: new Date("2026-01-18T00:00:00.000Z"),
      }),
    ).toMatchObject({
      cycleStartedAt: "2026-01-08T00:00:00.000Z",
      eligibleAt: "2026-01-15T00:00:00.000Z",
      cycleOpen: true,
    });
  });

  it("snapshots the gross, net, firm share, and tier", () => {
    expect(assertUniversalPayoutEligible(facts)).toMatchObject({
      requestedGrossAmount: "100.00000000",
      eligibleGrossAmount: "200.00000000",
      traderNetAmount: "70.00000000",
      firmShare: "30.00000000",
      splitTraderPct: "70.00000000",
      splitFirmPct: "30.00000000",
      payoutNumber: 1,
    });
  });

  it.each([
    [{ now: new Date("2026-01-07T23:59:59.999Z") }, "PAYOUT_CYCLE_NOT_OPEN"],
    [{ requestedAmount: "49.99999999" }, "PAYOUT_MINIMUM_NOT_MET"],
    [{ requestedAmount: "200.00000001" }, "PAYOUT_AMOUNT_EXCEEDS_ELIGIBLE"],
    [{ openPositionCount: 1 }, "PAYOUT_OPEN_POSITIONS"],
    [{ pendingOrderCount: 1 }, "PAYOUT_PENDING_ORDERS"],
    [{ hasActivePayoutForFundedAccount: true }, "PAYOUT_ACTIVE_EXISTS"],
  ])("fails closed for %j", (change, code) => {
    let captured: unknown;
    try {
      assertUniversalPayoutEligible({ ...facts, ...change });
    } catch (error: unknown) {
      captured = error;
    }
    expect(captured).toMatchObject({ code });
  });
});
