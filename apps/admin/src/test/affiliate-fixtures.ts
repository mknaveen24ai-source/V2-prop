export const aff = {
  affiliate: "a1111111-1111-4111-8111-111111111111",
  user: "b2222222-2222-4222-8222-222222222222",
  code: "c3333333-3333-4333-8333-333333333333",
  admin: "d4444444-4444-4444-8444-444444444444",
  draft: "e5555555-5555-4555-8555-555555555555",
  active: "f6666666-6666-4666-8666-666666666666",
  withdrawal: "a7777777-7777-4777-8777-777777777777",
  event: "a8888888-8888-4888-8888-888888888888",
  obligation: "a9999999-9999-4999-8999-999999999999",
} as const;

export const directoryEntry = {
  affiliateId: aff.affiliate,
  userId: aff.user,
  status: "ACTIVE",
  lifetimeRenewals: "120",
  achievedTier: 3,
  tierRate: "15.00000000",
  nextThreshold: "200",
  commissionRecognized: "1500.50000000",
  withdrawalReserved: "100.00000000",
  withdrawalPaid: "300.00000000",
  available: "1100.50000000",
  codeCount: 1,
};

export const codeRow = {
  id: aff.code,
  affiliateId: aff.affiliate,
  code: "ALPHA10",
  status: "ACTIVE",
};

export function overrideVersion(over: Record<string, unknown> = {}) {
  return {
    id: aff.draft,
    affiliateCodeId: aff.code,
    versionNumber: 2,
    active: true,
    ratePct: "50.00000000",
    effectiveFrom: "2026-11-01T00:00:00Z",
    supersededAt: null,
    reason: "Founder approved",
    source: "ADMIN",
    createdByAdminId: aff.admin,
    auditEventId: null,
    ...over,
  };
}

export const settings = {
  code: codeRow,
  achievedTier: 3,
  tierRate: "15.00000000",
  effectiveRate: "50.00000000",
  source: "OVERRIDE",
  currentVersion: 2,
  override: overrideVersion(),
  history: [overrideVersion()],
  protectedRates: { firstPurchase: "40.00000000", reactivation: "10.00000000" },
};

export function discountVersion(over: Record<string, unknown> = {}) {
  return {
    id: aff.draft,
    scope: "GLOBAL",
    affiliateCodeId: null,
    versionNumber: 1,
    status: "DRAFT",
    discountType: null,
    value: null,
    capKind: null,
    capUsd: null,
    validFrom: null,
    validUntil: null,
    eligiblePlans: null,
    eligibleSizes: null,
    eligiblePurposes: null,
    reason: "Initial draft",
    draftedByAdminId: aff.admin,
    activatedByAdminId: null,
    activationAuditEventId: null,
    createdAt: "2026-11-02T00:00:00Z",
    activatedAt: null,
    supersededAt: null,
    ...over,
  };
}

export function policyVersion(over: Record<string, unknown> = {}) {
  return {
    id: aff.draft,
    versionNumber: 1,
    status: "ACTIVE",
    multiweekFirstPurchaseAllocation: null,
    firstFundedActivationCategory: null,
    reactivationCountsTowardRenewals: false,
    reason: "Founder decision",
    draftedByAdminId: aff.admin,
    activatedByAdminId: aff.admin,
    activationAuditEventId: null,
    createdAt: "2026-11-02T00:00:00Z",
    activatedAt: "2026-11-03T00:00:00Z",
    supersededAt: null,
    ...over,
  };
}

export function withdrawal(over: Record<string, unknown> = {}) {
  return {
    id: aff.withdrawal,
    affiliateId: aff.affiliate,
    amount: "100.00000000",
    status: "PAYMENT_UNKNOWN",
    destinationNetwork: "TRON",
    destinationAsset: "USDT",
    walletHashTail: "9f3a",
    requestedAt: "2026-11-05T00:00:00Z",
    decidedAt: "2026-11-05T01:00:00Z",
    decidedByAdminId: aff.admin,
    decisionReason: "Approved",
    settledAt: null,
    settlementReference: null,
    ledgerTransactionId: null,
    version: 2,
    ...over,
  };
}

export const ledger = {
  affiliateId: aff.affiliate,
  asOf: "2026-11-08T00:00:00Z",
  currency: "USD",
  totals: {
    recognized: "1500.50000000",
    available: "1100.50000000",
    reserved: "100.00000000",
    paid: "300.00000000",
  },
  entries: [
    {
      id: aff.event,
      paymentId: "pay_123",
      category: "ORDINARY_RENEWAL",
      allocatedWeeks: 2,
      countedWeeks: 2,
      countBefore: "118",
      countAfter: "120",
      tierBefore: 3,
      tierAfter: 3,
      defaultRate: "15.00000000",
      overrideRate: "50.00000000",
      effectiveRate: "50.00000000",
      netBasis: "40.00000000",
      commissionAmount: "20.00000000",
      recognizedAt: "2026-11-04T00:00:00Z",
      obligationId: aff.obligation,
      affiliateCodeId: aff.code,
      ledgerTransactionId: null,
    },
  ],
  nextCursor: null,
};
