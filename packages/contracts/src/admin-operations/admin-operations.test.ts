import { describe, expect, it } from "vitest";
import {
  adminActivationRequestSchema,
  adminCommissionOverrideRequestSchema,
  adminEvaluationJourneySchema,
  adminPhaseWorkspaceSchema,
  adminReviewDecisionRequestSchema,
  adminTradeHistoryPageSchema,
  adminTradeHistoryQuerySchema,
  affiliateCategoryPolicyDraftRequestSchema,
  affiliateCategoryPolicyVersionSchema,
  affiliateDiscountDraftRequestSchema,
  affiliateDiscountPreviewSchema,
  affiliateDiscountVersionSchema,
  boundaryDayReleaseRequestSchema,
  qualificationResolveRequestSchema,
  qualificationResolveResultSchema,
  subscriptionPriceListSchema,
  subscriptionPricePublishRequestSchema,
} from "./index.js";

const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";
const U3 = "33333333-3333-4333-8333-333333333333";
function omit<T extends object, K extends keyof T>(value: T, key: K): Omit<T, K> {
  const copy = { ...value };
  delete copy[key];
  return copy;
}

const NOW = "2026-11-08T12:00:00.123456+00:00";

describe("evaluation journey and phase workspace", () => {
  const journey = {
    traderId: U1,
    challengeId: U2,
    asOf: NOW,
    plan: "TWO_STEP",
    accountSize: "50000.00000000",
    status: "ACTIVE",
    currentPhaseNumber: 1,
    totalPhases: 2,
    adoption: { model: "ROLLING", ruleSnapshotVersion: "v1" },
    phases: [
      {
        phaseId: U3,
        phaseNumber: 1,
        status: "ACTIVE",
        ruleSnapshotVersion: "v1",
        attempts: [
          {
            attemptId: U1,
            attemptNumber: 1,
            status: "ACTIVE",
            version: "2",
            startedAt: NOW,
            endedAt: null,
            deadlineAt: null,
            tradingAccountId: U2,
            publicAccountId: "PV-1",
            historical: false,
            qualification: null,
          },
        ],
      },
    ],
    notStartedPhaseNumbers: [2],
    sectionAccess: { SUMMARY: "AVAILABLE", TRADES: "FORBIDDEN" },
    createdAt: NOW,
    completedAt: null,
  };
  it("lists an unstarted phase without inventing it", () => {
    expect(adminEvaluationJourneySchema.safeParse(journey).success).toBe(true);
    expect(journey.phases.map((phase) => phase.phaseNumber)).not.toContain(2);
    expect(
      adminEvaluationJourneySchema.safeParse({
        ...journey,
        phases: [{ ...journey.phases[0], phaseNumber: 5 }],
      }).success,
    ).toBe(false);
  });
  it("names the whole lineage in the workspace header and withholds forbidden sections", () => {
    const workspace = {
      header: {
        traderId: U1,
        challengeId: U2,
        phaseId: U3,
        phaseNumber: 2,
        attemptId: U1,
        attemptNumber: 1,
        tradingAccountId: U2,
        publicAccountId: "PV-2",
        plan: "TWO_STEP",
        accountSize: "50000.00000000",
      },
      asOf: NOW,
      historical: false,
      attemptStatus: "PENDING_ADMIN_REVIEW",
      attemptVersion: "7",
      adoption: { model: "ROLLING", ruleSnapshotVersion: null },
      ruleSnapshot: { profitTargetPct: "6.00000000" },
      sectionAccess: { SUMMARY: "AVAILABLE", REVIEW: "FORBIDDEN" },
      summary: null,
      lifecycle: { model: "UNAVAILABLE", lifecycle: null },
      qualification: null,
      review: null,
      approvalConsequence: "FINAL_APPROVAL_REQUIRES_PAID_FUNDED_ACTIVATION",
    };
    expect(adminPhaseWorkspaceSchema.safeParse(workspace).success).toBe(true);
    expect(
      adminPhaseWorkspaceSchema.safeParse({
        ...workspace,
        header: { ...workspace.header, attemptId: undefined },
      }).success,
    ).toBe(false);
  });
});

describe("trade history", () => {
  const trade = {
    tradeId: U1,
    scope: {
      tradingAccountId: U2,
      publicAccountId: "PV-1",
      challengeId: U3,
      phaseNumber: 1,
      attemptId: U1,
      attemptNumber: 1,
    },
    symbol: "EURUSD",
    side: "BUY",
    positionStatus: "CLOSED",
    initialVolume: "1.00",
    closedVolume: "1.00",
    entryPrice: "1.08123",
    averageExitPrice: "1.07999",
    grossRealizedPnl: "-124.00",
    netRealizedPnl: "-131.50",
    commission: "7.00",
    swap: "0.50",
    openedAt: NOW,
    closedAt: NOW,
    closeReason: "SUBSCRIPTION_EXPIRY",
    executionCount: 1,
    executions: [
      {
        id: U3,
        orderId: null,
        executionType: "PARTIAL_CLOSE",
        side: "SELL",
        volume: "0.40",
        executionPrice: "1.07999",
        commission: "2.80",
        swap: "0.00",
        grossRealizedPnl: null,
        netRealizedPnl: null,
        closeReason: "ACCOUNT_TERMINATION",
        executedAt: NOW,
      },
    ],
  };
  const page = {
    scope: { kind: "ACCOUNT", traderId: null, accountId: U2 },
    asOf: NOW,
    adoption: { model: "ROLLING", ruleSnapshotVersion: "v1" },
    trades: [trade],
    pagination: { limit: 50, hasMore: true, nextCursor: "eyJjIjoiMjAyNiJ9" },
  };
  it("keeps negative decimal strings, null unknowns and the ten close reasons", () => {
    expect(adminTradeHistoryPageSchema.safeParse(page).success).toBe(true);
    expect(
      adminTradeHistoryPageSchema.safeParse({
        ...page,
        trades: [{ ...trade, closeReason: "SOMETHING_ELSE" }],
      }).success,
    ).toBe(false);
    expect(
      adminTradeHistoryPageSchema.safeParse({
        ...page,
        trades: [{ ...trade, netRealizedPnl: -131.5 }],
      }).success,
    ).toBe(false);
  });
  it("requires a cursor exactly when more pages exist", () => {
    expect(
      adminTradeHistoryPageSchema.safeParse({
        ...page,
        pagination: { limit: 50, hasMore: false, nextCursor: "x" },
      }).success,
    ).toBe(false);
    expect(
      adminTradeHistoryPageSchema.safeParse({
        ...page,
        pagination: { limit: 50, hasMore: true, nextCursor: null },
      }).success,
    ).toBe(false);
  });
  it("bounds filters and refuses unknown or unbounded ones", () => {
    const parsed = adminTradeHistoryQuerySchema.parse({
      symbol: "EURUSD",
      from: "2026-11-01T00:00:00Z",
      limit: "25",
    });
    expect(parsed.limit).toBe(25);
    expect(adminTradeHistoryQuerySchema.parse({}).limit).toBe(50);
    for (const bad of [
      { limit: 101 },
      { symbol: "eur usd" },
      { closeReason: "X" },
      { from: "yesterday" },
      { sql: "1" },
    ])
      expect(adminTradeHistoryQuerySchema.safeParse(bad).success).toBe(false);
  });
});

describe("versioned review decision", () => {
  const decision = {
    decision: "APPROVE",
    reason: "meets target",
    idempotencyKey: U1,
    expectedAttemptVersion: "7",
    expectedLifecycleVersion: "9",
    expectedPhaseNumber: 1,
  };
  it("requires the attempt version and the reviewed phase", () => {
    expect(adminReviewDecisionRequestSchema.safeParse(decision).success).toBe(true);
    const noVersion = omit(decision, "expectedAttemptVersion");
    expect(adminReviewDecisionRequestSchema.safeParse(noVersion).success).toBe(false);
    const noPhase = omit(decision, "expectedPhaseNumber");
    expect(adminReviewDecisionRequestSchema.safeParse(noPhase).success).toBe(false);
    expect(
      adminReviewDecisionRequestSchema.safeParse({ ...decision, expectedAttemptVersion: 7 })
        .success,
    ).toBe(false);
  });
  it("lets a legacy attempt omit the lifecycle version", () => {
    const legacy = omit(decision, "expectedLifecycleVersion");
    expect(adminReviewDecisionRequestSchema.safeParse(legacy).success).toBe(true);
  });
});

describe("qualification REVIEW_REQUIRED resolution", () => {
  const request = {
    qualificationId: U1,
    expectedLifecycleVersion: "4",
    expectedReconciliationSequence: 2,
    reason: "evidence reviewed",
    idempotencyKey: "resolve-0001",
  };
  it("accepts versions and a reason and nothing editable", () => {
    expect(qualificationResolveRequestSchema.safeParse(request).success).toBe(true);
    for (const key of [
      "preLiquidationBalance",
      "postLiquidationBalance",
      "profitTarget",
      "riskStatus",
      "liquidationState",
      "balance",
      "pnl",
    ])
      expect(
        qualificationResolveRequestSchema.safeParse({ ...request, [key]: "1.00000000" }).success,
      ).toBe(false);
  });
  it("returns an append-only outcome that can stay unresolved with an investigation link", () => {
    const result = {
      qualificationId: U1,
      attemptId: U2,
      appended: false,
      status: "REVIEW_REQUIRED",
      sequence: 2,
      reasonCode: "EVIDENCE_MISSING",
      preLiquidationBalance: null,
      postLiquidationBalance: null,
      lifecycleVersion: "4",
      recordedAt: NOW,
      investigationPath: "/accounts/" + U3,
      replayed: false,
    };
    expect(qualificationResolveResultSchema.safeParse(result).success).toBe(true);
  });
});

describe("boundary-day release", () => {
  const request = {
    captureId: U1,
    expectedFenceId: U2,
    reason: "flat capture verified",
    idempotencyKey: "release-0001",
  };
  it("accepts evidence ids, a fence and a reason", () => {
    expect(boundaryDayReleaseRequestSchema.safeParse(request).success).toBe(true);
    expect(
      boundaryDayReleaseRequestSchema.safeParse({
        ...request,
        quoteIds: [U3],
        expectedLifecycleVersion: "5",
      }).success,
    ).toBe(true);
  });
  it("refuses every typed reference, equity, floor or balance number", () => {
    for (const key of [
      "referenceEquity",
      "computedEquity",
      "equity",
      "floor",
      "balance",
      "reference",
      "dailyFloor",
    ]) {
      expect(
        boundaryDayReleaseRequestSchema.safeParse({ ...request, [key]: "50000.00000000" }).success,
      ).toBe(false);
      expect(boundaryDayReleaseRequestSchema.safeParse({ ...request, [key]: 50000 }).success).toBe(
        false,
      );
    }
    expect(
      boundaryDayReleaseRequestSchema.safeParse({ ...request, idempotencyKey: "short" }).success,
    ).toBe(false);
  });
});

describe("affiliate configuration", () => {
  it("accepts a commission override of 0 and 100 inclusive and null, and refuses outside 0..100", () => {
    for (const ratePct of [
      "0",
      "0.00000000",
      "5",
      "17.5",
      "99.99999999",
      "100",
      "100.00000000",
      null,
    ])
      expect(
        adminCommissionOverrideRequestSchema.safeParse({
          ratePct,
          reason: "tier review",
          expectedVersion: 0,
        }).success,
        String(ratePct),
      ).toBe(true);
    for (const ratePct of ["-1", "100.00000001", "101", "1e2", "abc", "", 5, "5.123456789"])
      expect(
        adminCommissionOverrideRequestSchema.safeParse({
          ratePct,
          reason: "tier review",
          expectedVersion: 0,
        }).success,
        String(ratePct),
      ).toBe(false);
  });
  it("keeps D10 unset distinct from zero and false", () => {
    const empty = affiliateDiscountDraftRequestSchema.parse({
      fields: {},
      reason: "start draft",
      expectedLatestVersion: 0,
    });
    expect(empty.fields).toEqual({});
    const explicitNulls = affiliateDiscountDraftRequestSchema.parse({
      fields: { value: null, validFrom: null, eligiblePlans: null },
      reason: "start draft",
      expectedLatestVersion: 0,
    });
    expect(explicitNulls.fields).toEqual({ value: null, validFrom: null, eligiblePlans: null });
    expect(
      affiliateDiscountDraftRequestSchema.safeParse({
        fields: { discountType: "FREE" },
        reason: "x draft",
        expectedLatestVersion: 0,
      }).success,
    ).toBe(false);
    expect(
      affiliateDiscountDraftRequestSchema.safeParse({
        fields: { value: 10 },
        reason: "x draft",
        expectedLatestVersion: 0,
      }).success,
    ).toBe(false);
  });
  it("names missing D10 fields in an incomplete preview and lists exact USD lines in a complete one", () => {
    expect(
      affiliateDiscountPreviewSchema.safeParse({
        complete: false,
        missing: ["capKind", "validFrom"],
      }).success,
    ).toBe(true);
    const line = {
      plan: "ONE_STEP",
      size: "10000",
      purpose: "RENEWAL",
      listPrice: "14.99000000",
      candidateDiscount: "3.00000000",
      winningSource: "AFFILIATE_CODE",
      winningDiscount: "3.00000000",
      net: "11.99000000",
      commissionBasis: "11.99000000",
    };
    expect(
      affiliateDiscountPreviewSchema.safeParse({ complete: true, lines: [line], unsafe: [] })
        .success,
    ).toBe(true);
    expect(
      affiliateDiscountPreviewSchema.safeParse({
        complete: true,
        lines: [{ ...line, net: 11.99 }],
        unsafe: [],
      }).success,
    ).toBe(false);
  });
  it("parses an unset discount version (all null) without defaulting", () => {
    const version = {
      id: U1,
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
      reason: "draft",
      draftedByAdminId: U2,
      activatedByAdminId: null,
      activationAuditEventId: null,
      createdAt: NOW,
      activatedAt: null,
      supersededAt: null,
    };
    expect(affiliateDiscountVersionSchema.parse(version).value).toBeNull();
    expect(affiliateDiscountVersionSchema.safeParse({ ...version, value: 0 }).success).toBe(false);
  });
  it("distinguishes D18 unset, false and a value", () => {
    const draft = (values: Record<string, unknown>) =>
      affiliateCategoryPolicyDraftRequestSchema.parse({
        values,
        reason: "policy draft",
        expectedLatestVersion: 0,
      });
    expect(draft({}).values.reactivationCountsTowardRenewals).toBeUndefined();
    expect(
      draft({ reactivationCountsTowardRenewals: null }).values.reactivationCountsTowardRenewals,
    ).toBeNull();
    expect(
      draft({ reactivationCountsTowardRenewals: false }).values.reactivationCountsTowardRenewals,
    ).toBe(false);
    expect(
      draft({ reactivationCountsTowardRenewals: true }).values.reactivationCountsTowardRenewals,
    ).toBe(true);
    expect(
      affiliateCategoryPolicyDraftRequestSchema.safeParse({
        values: { reactivationCountsTowardRenewals: "no" },
        reason: "policy draft",
        expectedLatestVersion: 0,
      }).success,
    ).toBe(false);
    const version = {
      id: U1,
      versionNumber: 0,
      status: "ACTIVE",
      multiweekFirstPurchaseAllocation: null,
      firstFundedActivationCategory: null,
      reactivationCountsTowardRenewals: null,
      reason: "initial",
      draftedByAdminId: U2,
      activatedByAdminId: null,
      activationAuditEventId: null,
      createdAt: NOW,
      activatedAt: null,
      supersededAt: null,
    };
    expect(
      affiliateCategoryPolicyVersionSchema.parse(version).reactivationCountsTowardRenewals,
    ).toBeNull();
    expect(
      affiliateCategoryPolicyVersionSchema.parse({
        ...version,
        reactivationCountsTowardRenewals: false,
      }).reactivationCountsTowardRenewals,
    ).toBe(false);
  });
  it("activation names the replaced version and a reason", () => {
    expect(
      adminActivationRequestSchema.safeParse({
        reason: "approved policy",
        expectedActiveVersion: null,
      }).success,
    ).toBe(true);
    expect(adminActivationRequestSchema.safeParse({ reason: "approved policy" }).success).toBe(
      false,
    );
  });
});

describe("subscription prices", () => {
  const price = (plan: string, size: string) => ({
    id: U1,
    plan,
    accountSize: size,
    version: 1,
    unitPrice: "14.99000000",
    effectiveFrom: NOW,
    reason: "approved",
  });
  it("lists exactly the ten effective prices", () => {
    const sizes = ["10000", "25000", "50000", "100000", "200000"].map((size) => `${size}.00000000`);
    const ten = ["ONE_STEP", "TWO_STEP"].flatMap((plan) => sizes.map((size) => price(plan, size)));
    expect(subscriptionPriceListSchema.safeParse(ten).success).toBe(true);
    expect(subscriptionPriceListSchema.safeParse(ten.slice(1)).success).toBe(false);
  });
  it("publishes only a strict exact price with a version and reason", () => {
    const request = {
      plan: "ONE_STEP",
      size: "10000.00000000",
      unitPrice: "15.99",
      reason: "approved policy",
      expectedVersion: 1,
    };
    expect(subscriptionPricePublishRequestSchema.safeParse(request).success).toBe(true);
    for (const bad of [
      { unitPrice: 15.99 },
      { unitPrice: "-1.00" },
      { unitPrice: "1e2" },
      { expectedVersion: 0 },
      { size: "10000" },
      { extra: 1 },
    ])
      expect(subscriptionPricePublishRequestSchema.safeParse({ ...request, ...bad }).success).toBe(
        false,
      );
  });
});
