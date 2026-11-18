import { describe, expect, it } from "vitest";
import {
  affiliateOwnReadSchema,
  affiliateWithdrawalRequestSchema,
  affiliateWithdrawalViewSchema,
  isAffiliateWithdrawalSendUnknown,
  legacyHistoricalPaymentSchema,
  legacyHistoricalSubscriptionSchema,
  payoutEligibilitySchema,
  payoutProceedPreviewSchema,
  rollingBillingDashboardSchema,
  rollingObligationRecordSchema,
  rollingObligationViewSchema,
  rollingPayoutEligibilitySchema,
  rollingPurchaseRequestSchema,
  rollingQuoteRequestSchema,
  rollingQuoteResponseSchema,
  rollingRenewalRequestSchema,
  rollingSubscriptionSchema,
} from "./index.js";

const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";
const U3 = "33333333-3333-4333-8333-333333333333";
const NOW = "2026-11-08T12:00:00.123456Z";

/** Keys that belong to the calendar model and must never appear on a ROLLING branch. */
const CALENDAR_KEYS = [
  "renewalAnchor",
  "nextRenewalDeadline",
  "nextPaymentWindow",
  "nextEligibleWeek",
  "paymentWindowOpen",
  "fundedUnlockFee",
  "fundedUnlockEligible",
  "unlockFee",
  "unlockBasis",
  "subsequentRate",
  "firstPurchaseRate",
  "cycleOpen",
  "billingAllowed",
  "cycleStartedAt",
  "eligibleAt",
  "periodStart",
  "periodEnd",
  "deadline",
  "weeklyFee",
];

function collectKeys(
  schema: unknown,
  seen = new Set<unknown>(),
  keys = new Set<string>(),
): Set<string> {
  if (seen.has(schema) || typeof schema !== "object" || schema === null) return keys;
  seen.add(schema);
  const def = (schema as { def?: Record<string, unknown> }).def ?? {};
  const shape = (schema as { shape?: Record<string, unknown> }).shape;
  if (shape !== undefined)
    for (const [key, child] of Object.entries(shape)) {
      keys.add(key);
      collectKeys(child, seen, keys);
    }
  for (const value of Object.values(def)) {
    if (Array.isArray(value)) value.forEach((child) => collectKeys(child, seen, keys));
    else collectKeys(value, seen, keys);
  }
  const element = (schema as { element?: unknown }).element;
  if (element !== undefined) collectKeys(element, seen, keys);
  return keys;
}

function obligationRecord(overrides: Record<string, unknown> = {}) {
  return {
    obligationId: U1,
    subscriptionId: U2,
    purpose: "SUBSCRIPTION_RENEWAL",
    state: "SETTLED",
    purchasedWeeks: 2,
    durationSeconds: "1209600",
    unitPrice: "29.99000000",
    priceVersionId: U3,
    baseAmount: "59.98000000",
    discountAmount: "0.00000000",
    amount: "59.98000000",
    currency: "USD",
    discountSource: "NONE",
    commissionCategory: "ORDINARY_RENEWAL",
    invoiceIssuedAt: NOW,
    invoiceValidUntil: "2026-11-08T13:00:00.000000+00:00",
    settledAt: NOW,
    payment: { paymentId: "PAY-1", status: "CONFIRMED", checkoutLink: null, expiresAt: null },
    coverageGrant: {
      kind: "ADVANCE",
      periodId: U3,
      purchasedWeeks: 2,
      durationSeconds: "1209600",
      startsAt: "2026-11-15T00:00:00+00:00",
      endsAt: "2026-11-29T00:00:00+00:00",
      previousPaidThrough: "2026-11-15T00:00:00+00:00",
      activatedAt: "2026-11-01T00:00:00+00:00",
    },
    estimatedEndAt: null,
    createdAt: NOW,
    ...overrides,
  };
}

function subscription(overrides: Record<string, unknown> = {}) {
  return {
    model: "ROLLING",
    subscriptionId: U2,
    scope: "EVALUATION",
    plan: "ONE_STEP",
    accountSize: "50000.00000000",
    target: {
      lifecycleId: U1,
      evaluationChallengeId: U3,
      fundedAccountId: null,
      tradingAccountId: U1,
      publicAccountId: "PV-100",
    },
    priceVersionId: U3,
    priceVersion: "1",
    unitPrice: "49.99000000",
    activatedAt: "2026-11-01T00:00:00+00:00",
    paidThrough: "2026-11-15T00:00:00+00:00",
    unpaidTerminationAt: "2026-11-25T00:00:00+00:00",
    coverage: "ACTIVE",
    lifecycleState: "OPEN",
    blockers: [],
    canRenew: true,
    purchasableWeeks: [1, 2, 3, 4],
    currentObligation: obligationRecord(),
    ...overrides,
  };
}

describe("rolling billing requests mirror the Phase 5 controller", () => {
  it("accepts a 1/2/3/4-week purchase and renewal and refuses client money and unknown keys", () => {
    for (const weeks of [1, 2, 3, 4]) {
      expect(rollingPurchaseRequestSchema.safeParse({ productId: U1, weeks }).success).toBe(true);
      expect(
        rollingRenewalRequestSchema.safeParse({ weeks, expectedNetAmount: "29.99000000" }).success,
      ).toBe(true);
    }
    expect(
      rollingPurchaseRequestSchema.safeParse({ productId: U1, weeks: 1, amount: "1.00000000" })
        .success,
    ).toBe(false);
    expect(
      rollingPurchaseRequestSchema.safeParse({ productId: U1, weeks: 1, price: "1" }).success,
    ).toBe(false);
    expect(rollingRenewalRequestSchema.safeParse({ weeks: 0 }).success).toBe(false);
    expect(rollingRenewalRequestSchema.safeParse({ weeks: 1.5 }).success).toBe(false);
  });
  it("requires exactly one quote target and a decimal-string expected net", () => {
    expect(rollingQuoteRequestSchema.safeParse({ productId: U1, weeks: 1 }).success).toBe(true);
    expect(rollingQuoteRequestSchema.safeParse({ subscriptionId: U1, weeks: 1 }).success).toBe(
      true,
    );
    expect(rollingQuoteRequestSchema.safeParse({ weeks: 1 }).success).toBe(false);
    expect(
      rollingQuoteRequestSchema.safeParse({ productId: U1, subscriptionId: U2, weeks: 1 }).success,
    ).toBe(false);
    expect(
      rollingRenewalRequestSchema.safeParse({ weeks: 1, expectedNetAmount: 29.99 }).success,
    ).toBe(false);
    expect(
      rollingRenewalRequestSchema.safeParse({ weeks: 1, expectedNetAmount: "29.99" }).success,
    ).toBe(false);
  });
  it("parses the server quote and refuses a float money field", () => {
    const quote = {
      plan: "TWO_STEP",
      size: "25000.00000000",
      weeks: 3,
      priceVersionId: U1,
      priceVersion: 1,
      unitPrice: "23.99000000",
      gross: "71.97000000",
      discount: {
        source: "AFFILIATE_CODE",
        versionId: U2,
        discount: "7.19700000",
        net: "64.77300000",
      },
      net: "64.77300000",
      commissionBasis: "64.77300000",
      policyBlockedReason: null,
    };
    expect(rollingQuoteResponseSchema.safeParse(quote).success).toBe(true);
    expect(rollingQuoteResponseSchema.safeParse({ ...quote, net: 64.773 }).success).toBe(false);
    expect(rollingQuoteResponseSchema.safeParse({ ...quote, gross: "71.97" }).success).toBe(false);
  });
  it("parses an issued obligation view with exact strings", () => {
    const view = {
      subscriptionId: U1,
      obligationId: U2,
      purpose: "FUNDED_ACTIVATION",
      purchasedWeeks: 1,
      durationSeconds: "604800",
      unitPrice: "95.99000000",
      baseAmount: "95.99000000",
      discountAmount: "0.00000000",
      amount: "95.99000000",
      currency: "USD",
      discountSource: "NONE",
      commissionCategory: "FIRST_PURCHASE",
      priceVersionId: U3,
      evaluationChallengeId: null,
      state: "DUE",
    };
    expect(rollingObligationViewSchema.safeParse(view).success).toBe(true);
    expect(
      rollingObligationViewSchema.safeParse({ ...view, durationSeconds: 604800 }).success,
    ).toBe(false);
  });
});

describe("rolling subscription read DTO", () => {
  it("parses a rolling subscription with committed grant distinct from the estimated end", () => {
    expect(rollingSubscriptionSchema.safeParse(subscription()).success).toBe(true);
    const pending = obligationRecord({
      state: "DUE",
      settledAt: null,
      coverageGrant: null,
      estimatedEndAt: "2026-12-06T12:00:00+00:00",
    });
    expect(rollingObligationRecordSchema.safeParse(pending).success).toBe(true);
  });
  it("has no calendar window, next-Monday, unlock or neutral cycle key anywhere on the rolling branch", () => {
    const keys = [
      ...collectKeys(rollingSubscriptionSchema),
      ...collectKeys(rollingObligationRecordSchema),
      ...collectKeys(rollingPayoutEligibilitySchema),
      ...collectKeys(affiliateOwnReadSchema),
    ];
    for (const forbidden of CALENDAR_KEYS) expect(keys, forbidden).not.toContain(forbidden);
    expect(keys).toContain("paidThrough");
  });
  it("refuses a calendar key injected into a rolling row", () => {
    for (const key of [
      "renewalAnchor",
      "nextRenewalDeadline",
      "fundedUnlockEligible",
      "nextPaymentWindow",
    ])
      expect(rollingSubscriptionSchema.safeParse(subscription({ [key]: null })).success).toBe(
        false,
      );
  });
  it("keeps the legacy calendar fields only inside explicitly historical records", () => {
    const dashboard = {
      asOf: NOW,
      rolling: { subscriptions: [subscription()], obligations: [obligationRecord()] },
      historical: {
        legacySubscriptions: [],
        legacyPayments: [
          {
            historical: true,
            obligation_id: U1,
            subscription_id: U2,
            purpose: "RENEWAL",
            amount: "29.99000000",
            period_start: "2026-10-05T00:00:00+00:00",
            period_end: "2026-10-12T00:00:00+00:00",
            deadline: "2026-10-12T00:00:00+00:00",
            obligation_state: "SETTLED",
            invoice_issued_at: null,
            invoice_valid_until: null,
            settled_at: null,
            payment_id: null,
            payment_status: null,
            checkout_link: null,
          },
        ],
      },
      page: 0,
      nextPage: null,
    };
    expect(rollingBillingDashboardSchema.safeParse(dashboard).success).toBe(true);
    const notHistorical = { ...dashboard.historical.legacyPayments[0], historical: false };
    expect(legacyHistoricalPaymentSchema.safeParse(notHistorical).success).toBe(false);
    expect(
      rollingBillingDashboardSchema.safeParse({
        ...dashboard,
        nextPaymentWindow: { start: NOW, end: NOW },
      }).success,
    ).toBe(false);
  });
  it("strips the actionable calendar fields from the historical subscription (Phase 10)", () => {
    const historical = {
      historical: true,
      subscriptionId: U1,
      accountSize: "10000.00000000",
      weeklyFee: "29.00000000",
      billingState: "PAID",
      paidThrough: "2026-10-12T00:00:00+00:00",
      renewalAnchor: "2026-10-05T00:00:00+00:00",
      evaluationChallengeId: null,
      fundedAccountId: null,
    };
    expect(legacyHistoricalSubscriptionSchema.safeParse(historical).success).toBe(true);
    for (const extra of [
      { fundedUnlockFee: "87.00000000" },
      { nextRenewalDeadline: NOW },
      { nextPaymentWindow: { start: NOW, end: NOW } },
    ])
      expect(
        legacyHistoricalSubscriptionSchema.safeParse({ ...historical, ...extra }).success,
      ).toBe(false);
    expect(
      legacyHistoricalSubscriptionSchema.safeParse({ ...historical, historical: false }).success,
    ).toBe(false);
  });
});

describe("payout eligibility view", () => {
  const eligibility = {
    model: "ROLLING",
    fundedAccountId: U1,
    fundedAccountStatus: "ACTIVE",
    tradingAccountStatus: "ACTIVE",
    kycApproved: true,
    hasActivePayout: false,
    openPositionCount: 0,
    pendingOrderCount: 0,
    paidPayoutCount: 2,
    nextPayoutNumber: 3,
    minimumMet: true,
    lifecycleState: "OPEN",
    entitled: true,
    activeHoldReasons: [],
    blockers: [],
    payoutProgression: ["60.00000000", "70.00000000", "80.00000000", "90.00000000", "100.00000000"],
    balanceThreshold: "51000.00000000",
    minimumGrossAmount: "1000.00000000",
    eligibleGrossAmount: "2345.67000000",
    balanceEligible: true,
    requiresFullAmount: true,
    settlementMode: "FULL",
    nextTraderSplitPct: "80.00000000",
    proceedHold: { held: false, payoutId: null, payoutStatus: null, since: null },
  };
  it("carries the exact eligible gross, full-amount rule, paid count and mode", () => {
    const parsed = rollingPayoutEligibilitySchema.parse(eligibility);
    expect(parsed.eligibleGrossAmount).toBe("2345.67000000");
    expect(parsed.requiresFullAmount).toBe(true);
    expect(parsed.paidPayoutCount).toBe(2);
    expect(payoutEligibilitySchema.safeParse(eligibility).success).toBe(true);
    // The legacy calendar arm is gone: a calendar-shaped answer no longer parses.
    expect(
      payoutEligibilitySchema.safeParse({
        fundedAccountId: U1,
        paymentWindowOpen: true,
        billingAllowed: true,
      }).success,
    ).toBe(false);
  });
  it("keeps partial mode consistent with requiresFullAmount", () => {
    const partial = {
      ...eligibility,
      paidPayoutCount: 5,
      requiresFullAmount: false,
      settlementMode: "PARTIAL",
    };
    expect(rollingPayoutEligibilitySchema.safeParse(partial).success).toBe(true);
    expect(
      rollingPayoutEligibilitySchema.safeParse({ ...partial, settlementMode: "FULL" }).success,
    ).toBe(false);
  });
  it("refuses the neutral cycle/window keys and float amounts on the rolling branch", () => {
    for (const key of [
      "paymentWindowOpen",
      "cycleOpen",
      "billingAllowed",
      "cycleStartedAt",
      "eligibleAt",
    ])
      expect(
        rollingPayoutEligibilitySchema.safeParse({ ...eligibility, [key]: true }).success,
      ).toBe(false);
    expect(
      rollingPayoutEligibilitySchema.safeParse({ ...eligibility, eligibleGrossAmount: 2345.67 })
        .success,
    ).toBe(false);
  });
  it("represents a Proceed hold for each settled payout status and refuses an unheld hold with a payout", () => {
    for (const payoutStatus of ["PAID", "REJECTED", "CANCELLED"])
      expect(
        rollingPayoutEligibilitySchema.safeParse({
          ...eligibility,
          activeHoldReasons: ["PAYOUT_PROCEED_REQUIRED"],
          proceedHold: { held: true, payoutId: U2, payoutStatus, since: NOW },
        }).success,
      ).toBe(true);
    expect(
      rollingPayoutEligibilitySchema.safeParse({
        ...eligibility,
        proceedHold: { held: false, payoutId: U2, payoutStatus: "PAID", since: NOW },
      }).success,
    ).toBe(false);
  });
  it("parses the Proceed preview with blockers and bigint versions as strings", () => {
    const preview = {
      blockers: ["PAYOUT_PROCEED_RECONCILIATION_PENDING"],
      facts: {
        payoutId: U1,
        payoutFundedAccountId: U2,
        lifecycleFundedAccountId: U2,
        payoutStatus: "PAID",
        payoutVersion: "4",
        lifecycleVersion: "9",
        lifecycleState: "OPEN",
        holdId: U3,
        holdVersion: "0",
        transferOutcomeState: "CONFIRMED",
        transferReconciliationStatus: "PENDING",
        coverageActive: true,
        unreconciledIntentCount: 0,
        openPositionCount: 0,
        workingOrderCount: 0,
        otherActiveHoldCount: 0,
        fundedStatus: "PAYOUT_LOCKED",
        instanceStatus: "ACTIVE",
        tradingStatus: "LOCKED",
        lockReason: "PAYOUT_ACTIVE",
        terminalDue: false,
      },
    };
    expect(payoutProceedPreviewSchema.safeParse(preview).success).toBe(true);
    expect(
      payoutProceedPreviewSchema.safeParse({
        ...preview,
        facts: { ...preview.facts, payoutVersion: 4 },
      }).success,
    ).toBe(false);
    expect(
      payoutProceedPreviewSchema.safeParse({ blockers: ["PAYOUT_PROCEED_NO_HOLD"], facts: null })
        .success,
    ).toBe(true);
  });
});

describe("affiliate own read", () => {
  const withdrawal = {
    id: U1,
    affiliateId: U2,
    amount: "100.00000000",
    status: "PAYMENT_UNKNOWN",
    destinationNetwork: "TRON",
    destinationAsset: "USDT",
    walletHashTail: "ab12cd34",
    requestedAt: NOW,
    decidedAt: NOW,
    decidedByAdminId: U3,
    decisionReason: "approved",
    settledAt: null,
    settlementReference: null,
    ledgerTransactionId: null,
    version: 3,
  };
  const read = {
    asOf: NOW,
    currency: "USD",
    codes: [{ code: "PV-ALPHA", status: "ACTIVE" }],
    attribution: null,
    tier: {
      achievedTier: 2,
      lifetimeRenewals: "120",
      nextThreshold: "200",
      currentOrdinaryRate: "15.00000000",
    },
    protectedRates: { firstPurchase: "40.00000000", reactivation: "10.00000000" },
    balance: {
      recognized: "300.00000000",
      available: "100.00000000",
      reserved: "100.00000000",
      paid: "100.00000000",
    },
    withdrawalMinimum: "100.00000000",
    commissions: [],
    withdrawals: [withdrawal],
    page: 0,
    nextPage: null,
  };
  it("parses tier, rates, money split, asOf and currency with SEND_UNKNOWN as a safe state", () => {
    expect(affiliateOwnReadSchema.safeParse(read).success).toBe(true);
    expect(isAffiliateWithdrawalSendUnknown(affiliateWithdrawalViewSchema.parse(withdrawal))).toBe(
      true,
    );
    expect(isAffiliateWithdrawalSendUnknown({ status: "PAID" })).toBe(false);
  });
  it("refuses the retired flat-rate keys, a wallet address and float money", () => {
    for (const extra of [
      { subsequentRate: "10" },
      { unlockBasis: "NORMAL_WEEKLY_FEE" },
      { firstPurchaseRate: "40" },
    ])
      expect(affiliateOwnReadSchema.safeParse({ ...read, ...extra }).success).toBe(false);
    expect(
      affiliateWithdrawalViewSchema.safeParse({ ...withdrawal, wallet: "TXyz..." }).success,
    ).toBe(false);
    expect(
      affiliateOwnReadSchema.safeParse({ ...read, balance: { ...read.balance, available: 100 } })
        .success,
    ).toBe(false);
  });
});

describe("P-09F affiliate withdrawal request: the wallet must be a trader wallet of its network", () => {
  const request = (asset: string, network: string, wallet: string) => ({
    amount: "100.00000000",
    password: "correct horse battery staple",
    destination: { asset, network, wallet, confirmWallet: wallet },
  });
  const accepts = (asset: string, network: string, wallet: string) =>
    affiliateWithdrawalRequestSchema.safeParse(request(asset, network, wallet)).success;

  it("accepts an ordinary address on every rail, with the network aliases the API accepts", () => {
    expect(accepts("BTC", "bitcoin", "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa")).toBe(true);
    expect(accepts("BTC", "BTC", "3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy")).toBe(true);
    expect(accepts("BTC", "BITCOIN_MAINNET", "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq")).toBe(
      true,
    );
    expect(accepts("USDT", "trc20", "TJEh7TX8sNj5uq4hXKyYdTrnGmeeG48top")).toBe(true);
    expect(accepts("USDT", "ERC20", "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed")).toBe(true);
    expect(accepts("USDT", "BEP20", "0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359")).toBe(true);
  });

  it("refuses a wallet that only has the right length, a wrong-network address and an unknown network", () => {
    expect(accepts("USDT", "TRC20", "TXunitTestWallet0000000000000001")).toBe(false);
    expect(accepts("USDT", "ETHEREUM", "0xtestwallet0001")).toBe(false);
    expect(accepts("BTC", "BTC", "bc1qtestwallet000000000000000001")).toBe(false);
    expect(accepts("USDT", "TRC20", "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed")).toBe(false);
    expect(accepts("BTC", "BTC", "TJEh7TX8sNj5uq4hXKyYdTrnGmeeG48top")).toBe(false);
    expect(accepts("USDT", "BSC", "0x00000000000000000000000000000000000000001")).toBe(false);
    expect(accepts("USDT", "SOLANA", "TJEh7TX8sNj5uq4hXKyYdTrnGmeeG48top")).toBe(false);
    expect(accepts("BTC", "TRC20", "TJEh7TX8sNj5uq4hXKyYdTrnGmeeG48top")).toBe(false);
  });

  it("refuses the USDT token contracts and the zero and burn addresses", () => {
    for (const [asset, network, wallet] of [
      ["USDT", "TRC20", "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t"],
      ["USDT", "ERC20", "0xdAC17F958D2ee523a2206206994597C13D831ec7"],
      ["USDT", "BEP20", "0x55d398326f99059ff775485246999027b3197955"],
      ["USDT", "BEP20", "0xdac17f958d2ee523a2206206994597c13d831ec7"],
      ["BTC", "BTC", "1111111111111111111114oLvT2"],
      ["BTC", "BTC", "1BitcoinEaterAddressDontSendf59kuE"],
      ["USDT", "TRC20", "T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb"],
      ["USDT", "TRC20", "TLsV52sRDL79HXGGm9yzwKibb6BeruhUzy"],
      ["USDT", "ERC20", "0x0000000000000000000000000000000000000000"],
      ["USDT", "BEP20", "0x000000000000000000000000000000000000dEaD"],
    ] as const)
      expect(accepts(asset, network, wallet), `${network} ${wallet}`).toBe(false);
  });
});
