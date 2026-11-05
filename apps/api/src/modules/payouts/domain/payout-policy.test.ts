import { describe, expect, it } from "vitest";
import { decimalFromString } from "@propfirm/shared/decimal";
import {
  approvePayout,
  assertRollingPayoutEligible,
  rollingPayoutAvailability,
  type RollingPayoutFacts,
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
    originalFundedSize: "5000.00000000",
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
    [0, "60.00000000"],
    [1, "70.00000000"],
    [2, "80.00000000"],
    [3, "90.00000000"],
    [4, "100.00000000"],
    [5, "100.00000000"],
    [6, "100.00000000"],
    [8, "100.00000000"],
  ])("uses the canonical split after %i paid payouts", (count, split) => {
    expect(universalTraderSplit(count)).toBe(split);
  });

  it("opens exactly seven days after activation and never exposes principal", () => {
    expect(universalPayoutAvailability(facts)).toEqual({
      minimumGrossAmount: "100.00000000",
      minimumMet: true,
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
      traderNetAmount: "60.00000000",
      firmShare: "40.00000000",
      splitTraderPct: "60.00000000",
      splitFirmPct: "40.00000000",
      payoutNumber: 1,
    });
  });

  it.each([
    [{ now: new Date("2026-01-07T23:59:59.999Z") }, "PAYOUT_CYCLE_NOT_OPEN"],
    [{ requestedAmount: "99.99999999" }, "PAYOUT_MINIMUM_NOT_MET"],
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

  it.each([
    ["5000", "100"],
    ["10000", "200"],
    ["25000", "500"],
    ["50000", "1000"],
    ["100000", "2000"],
    ["200000", "4000"],
  ])("enforces both gross minimums from original size %s", (size, minimum) => {
    const exact = {
      ...facts,
      originalFundedSize: size,
      currentBalance: decimalFromString(facts.startingBalance).plus(minimum).toFixed(8),
      requestedAmount: minimum,
    };
    expect(assertUniversalPayoutEligible(exact).minimumGrossAmount).toBe(
      decimalFromString(minimum).toFixed(8),
    );
    expect(() =>
      assertUniversalPayoutEligible({
        ...exact,
        requestedAmount: decimalFromString(minimum).minus("0.00000001").toFixed(8),
      }),
    ).toThrow("Minimum gross payout");
    expect(() =>
      assertUniversalPayoutEligible({
        ...exact,
        currentBalance: decimalFromString(exact.currentBalance).minus("0.00000001").toFixed(8),
      }),
    ).toThrow("Minimum gross payout");
  });

  it.each([0, 1, 2, 3, 4, 5, 6, 20])("reconciles accounting after %i paid payouts", (count) => {
    const payout = assertUniversalPayoutEligible({
      ...facts,
      requestedAmount: "100.00000001",
      paidPayoutCount: count,
      now: new Date(activatedAt.getTime() + (count + 1) * 7 * 86400000),
    });
    expect(decimalFromString(payout.traderNetAmount).plus(payout.firmShare).toFixed(8)).toBe(
      payout.requestedGrossAmount,
    );
  });
});

const rollingFacts: RollingPayoutFacts = {
  fundedAccountStatus: "ACTIVE",
  fundedMode: "UNIVERSAL",
  kycStatus: "APPROVED",
  balance: "105000.00000000",
  originalFundedSize: "100000.00000000",
  requestedAmount: "5000.00000000",
  openPositionCount: 0,
  undrainableOrderCount: 0,
  hasActivePayoutForFundedAccount: false,
  passwordReentryVerified: true,
  paidPayoutCount: 0,
};
describe("rolling payout policy V24-V27", () => {
  it("PS-1 accepts exactly 102 percent without calendar facts", () => {
    expect(
      assertRollingPayoutEligible({
        ...rollingFacts,
        balance: "102000.00000000",
        requestedAmount: "2000.00000000",
      }).remainingBalance,
    ).toBe("100000.00000000");
  });
  it.each([
    ["PS-2", { balance: "101999.99999999" }, "PAYOUT_BALANCE_BELOW_ELIGIBILITY"],
    ["PS-3", { balance: "100000.00000000" }, "PAYOUT_BALANCE_BELOW_ELIGIBILITY"],
    ["PS-4", { balance: "99999.99999999" }, "PAYOUT_BALANCE_BELOW_ELIGIBILITY"],
    [
      "PS-5",
      { fundedAccountStatus: "PAYOUT_LOCKED", kycStatus: "PENDING" },
      "PAYOUT_FUNDED_ACCOUNT_NOT_ACTIVE",
    ],
    ["PS-6", { fundedMode: "NON_SCALING", kycStatus: "PENDING" }, "PAYOUT_MODE_INVALID"],
    ["PS-7", { kycStatus: "PENDING", openPositionCount: 1 }, "PAYOUT_KYC_REQUIRED"],
    ["PS-8", { openPositionCount: 1, undrainableOrderCount: 1 }, "PAYOUT_OPEN_POSITIONS"],
    [
      "PS-9",
      { undrainableOrderCount: 1, hasActivePayoutForFundedAccount: true },
      "PAYOUT_ORDERS_DRAINING",
    ],
    [
      "PS-10",
      { hasActivePayoutForFundedAccount: true, passwordReentryVerified: false },
      "PAYOUT_ACTIVE_EXISTS",
    ],
    ["PS-11", { passwordReentryVerified: false, balance: "0" }, "PAYOUT_PASSWORD_REENTRY_REQUIRED"],
  ] as const)("%s fixed refusal order", (_, changes, code) => {
    expect(() => assertRollingPayoutEligible({ ...rollingFacts, ...changes })).toThrowError(
      expect.objectContaining({ code }),
    );
  });
  it("PS-12 below-principal availability clamps profit", () =>
    expect(
      rollingPayoutAvailability({ ...rollingFacts, balance: "99999" }).eligibleGrossAmount,
    ).toBe("0.00000000"));
  it("PS-13 invalid negative N refuses", () =>
    expect(() => rollingPayoutAvailability({ ...rollingFacts, paidPayoutCount: -1 })).toThrowError(
      expect.objectContaining({ code: "PAYOUT_TIER_INVALID" }),
    ));
  it("PS-14 nonintegral N refuses", () =>
    expect(() => rollingPayoutAvailability({ ...rollingFacts, paidPayoutCount: 0.5 })).toThrowError(
      expect.objectContaining({ code: "PAYOUT_TIER_INVALID" }),
    ));
  it.each([0, 1, 2, 3, 4, 5])(
    "PS-15..20 splits advance from paid count %s and preserve residual",
    (n) => {
      const result = assertRollingPayoutEligible({
        ...rollingFacts,
        paidPayoutCount: n,
        balance: "105000.00000001",
        requestedAmount: "5000.00000001",
      });
      expect(result.splitTraderPct).toBe(
        [
          "60.00000000",
          "70.00000000",
          "80.00000000",
          "90.00000000",
          "100.00000000",
          "100.00000000",
        ][n],
      );
      expect(decimalFromString(result.traderNetAmount).plus(result.firmShare).toFixed(8)).toBe(
        result.requestedGrossAmount,
      );
    },
  );
  it.each([0, 1, 2, 3, 4])("PS-21..25 first five require exact eligible amount at N=%s", (n) => {
    for (const requestedAmount of ["2000.00000000", "5000.00000001"]) {
      expect(() =>
        assertRollingPayoutEligible({ ...rollingFacts, paidPayoutCount: n, requestedAmount }),
      ).toThrowError(expect.objectContaining({ code: "PAYOUT_FULL_AMOUNT_REQUIRED" }));
    }
  });
  it("PS-26 exact first full settlement returns principal and 60/40", () =>
    expect(assertRollingPayoutEligible(rollingFacts)).toMatchObject({
      traderNetAmount: "3000.00000000",
      firmShare: "2000.00000000",
      remainingBalance: "100000.00000000",
      settlementMode: "FULL",
    }));
  it("PS-27 sixth payout accepts minimum", () =>
    expect(
      assertRollingPayoutEligible({ ...rollingFacts, paidPayoutCount: 5, requestedAmount: "2000" })
        .remainingBalance,
    ).toBe("103000.00000000"));
  it("PS-28 one unit below minimum refuses", () =>
    expect(() =>
      assertRollingPayoutEligible({
        ...rollingFacts,
        paidPayoutCount: 5,
        requestedAmount: "1999.99999999",
      }),
    ).toThrowError(expect.objectContaining({ code: "PAYOUT_MINIMUM_NOT_MET" })));
  it("PS-29 above profit refuses", () =>
    expect(() =>
      assertRollingPayoutEligible({
        ...rollingFacts,
        paidPayoutCount: 5,
        requestedAmount: "5000.00000001",
      }),
    ).toThrowError(expect.objectContaining({ code: "PAYOUT_AMOUNT_EXCEEDS_ELIGIBLE" })));
  it("PS-30 sixth full settlement leaves exactly principal", () =>
    expect(
      assertRollingPayoutEligible({ ...rollingFacts, paidPayoutCount: 5 }).remainingBalance,
    ).toBe("100000.00000000"));
  it("PS-31 partial settlement is labeled partial", () =>
    expect(
      assertRollingPayoutEligible({ ...rollingFacts, paidPayoutCount: 5, requestedAmount: "2000" })
        .settlementMode,
    ).toBe("PARTIAL"));
  it("PS-32 partial leaves 101000 from 103000", () =>
    expect(
      assertRollingPayoutEligible({
        ...rollingFacts,
        paidPayoutCount: 5,
        balance: "103000",
        requestedAmount: "2000",
      }).remainingBalance,
    ).toBe("101000.00000000"));
  it("PS-33 late paid counts retain 100 percent", () =>
    expect(
      assertRollingPayoutEligible({ ...rollingFacts, paidPayoutCount: 7 }).splitTraderPct,
    ).toBe("100.00000000"));
});
