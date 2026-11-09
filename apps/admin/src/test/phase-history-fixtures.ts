export const ids = {
  trader: "82000000-0000-4000-8000-000000000001",
  challenge: "82000000-0000-4000-8000-000000000002",
  phase1: "82000000-0000-4000-8000-000000000003",
  attempt1: "82000000-0000-4000-8000-000000000004",
  attempt1b: "82000000-0000-4000-8000-000000000005",
  account: "82000000-0000-4000-8000-000000000006",
  account1b: "82000000-0000-4000-8000-000000000007",
  trade1: "82000000-0000-4000-8000-000000000008",
  trade2: "82000000-0000-4000-8000-000000000009",
  execution1: "82000000-0000-4000-8000-00000000000a",
  execution2: "82000000-0000-4000-8000-00000000000b",
  order1: "82000000-0000-4000-8000-00000000000c",
  qualification: "82000000-0000-4000-8000-00000000000d",
  admin: "82000000-0000-4000-8000-00000000000e",
  review: "82000000-0000-4000-8000-00000000000f",
};

export const qualification = {
  qualificationId: ids.qualification,
  status: "REVIEW_REQUIRED",
  latestReconciliationSequence: 2,
  reasonCode: "COST_PROVENANCE_MISSING",
  preLiquidationBalance: "10400.00000000",
  postLiquidationBalance: null,
  lifecycleVersion: "9",
  recordedAt: "2026-11-02T10:00:00.000Z",
};

export const journey = {
  traderId: ids.trader,
  challengeId: ids.challenge,
  asOf: "2026-11-08T10:00:00.000Z",
  plan: "TWO_STEP",
  accountSize: "10000.00000000",
  status: "ACTIVE",
  currentPhaseNumber: 1,
  totalPhases: 2,
  adoption: { model: "ROLLING", ruleSnapshotVersion: "rules-v4" },
  phases: [
    {
      phaseId: ids.phase1,
      phaseNumber: 1,
      status: "ACTIVE",
      ruleSnapshotVersion: "rules-v4",
      attempts: [
        {
          attemptId: ids.attempt1b,
          attemptNumber: 2,
          status: "ACTIVE",
          version: "5",
          startedAt: "2026-11-03T00:00:00.000Z",
          endedAt: null,
          deadlineAt: null,
          tradingAccountId: ids.account1b,
          publicAccountId: "2S-00500",
          historical: false,
          qualification,
        },
        {
          attemptId: ids.attempt1,
          attemptNumber: 1,
          status: "FAILED",
          version: "4",
          startedAt: "2026-10-01T00:00:00.000Z",
          endedAt: "2026-10-20T00:00:00.000Z",
          deadlineAt: null,
          tradingAccountId: ids.account,
          publicAccountId: "2S-00400",
          historical: true,
          qualification: null,
        },
      ],
    },
  ],
  notStartedPhaseNumbers: [2],
  sectionAccess: { SUMMARY: "AVAILABLE" },
  createdAt: "2026-10-01T00:00:00.000Z",
  completedAt: null,
};

export const workspace = {
  header: {
    traderId: ids.trader,
    challengeId: ids.challenge,
    phaseId: ids.phase1,
    phaseNumber: 1,
    attemptId: ids.attempt1b,
    attemptNumber: 2,
    tradingAccountId: ids.account1b,
    publicAccountId: "2S-00500",
    plan: "TWO_STEP",
    accountSize: "10000.00000000",
  },
  asOf: "2026-11-08T10:00:00.000Z",
  historical: false,
  attemptStatus: "ACTIVE",
  attemptVersion: "5",
  adoption: { model: "ROLLING", ruleSnapshotVersion: "rules-v4" },
  ruleSnapshot: { profitTargetPct: "6.00000000" },
  sectionAccess: {
    SUMMARY: "AVAILABLE",
    TRADES: "AVAILABLE",
    ORDERS: "AVAILABLE",
    FILLS: "AVAILABLE",
    RISK: "AVAILABLE",
    QUALIFICATION: "AVAILABLE",
    REVIEW: "FORBIDDEN",
    AUDIT: "AVAILABLE",
  },
  summary: {
    tradingAccountId: ids.account1b,
    publicAccountId: "2S-00500",
    purpose: "CHALLENGE",
    status: "ACTIVE",
    balance: "10400.00000000",
    equity: "10412.50000000",
    realizedPnl: "400.00000000",
    openPositions: 0,
    overallFloor: "9600.00000000",
    dailyFloor: "10000.00000000",
    riskCapturedAt: "2026-11-08T09:59:00.000Z",
  },
  lifecycle: null,
  qualification,
  review: null,
  approvalConsequence: "ADVANCE_TO_NEXT_PHASE",
};

export function tradeItem(id: string, over: Record<string, unknown> = {}) {
  return {
    tradeId: id,
    scope: {
      tradingAccountId: ids.account1b,
      publicAccountId: "2S-00500",
      challengeId: ids.challenge,
      phaseNumber: 1,
      attemptId: ids.attempt1b,
      attemptNumber: 2,
    },
    symbol: "EURUSD",
    side: "BUY",
    positionStatus: "CLOSED",
    initialVolume: "1.00",
    closedVolume: "1.00",
    entryPrice: "1.08000",
    averageExitPrice: "1.07500",
    grossRealizedPnl: "-500.00",
    netRealizedPnl: "-507.25",
    commission: "7.00",
    swap: "0.25",
    openedAt: "2026-11-04T08:00:00.000Z",
    closedAt: "2026-11-04T09:00:00.000Z",
    closeReason: "STOP_LOSS",
    executionCount: 1,
    executions: [
      {
        id: ids.execution1,
        orderId: ids.order1,
        executionType: "SL",
        side: "SELL",
        volume: "1.00",
        executionPrice: "1.07500",
        commission: "7.00",
        swap: "0.25",
        grossRealizedPnl: "-500.00",
        netRealizedPnl: "-507.25",
        closeReason: "STOP_LOSS",
        executedAt: "2026-11-04T09:00:00.000Z",
      },
    ],
    ...over,
  };
}

export function tradePage(
  trades: unknown[],
  nextCursor: string | null,
  kind: "TRADER" | "ACCOUNT" = "TRADER",
) {
  return {
    scope: {
      kind,
      traderId: kind === "TRADER" ? ids.trader : null,
      accountId: kind === "ACCOUNT" ? ids.account1b : null,
    },
    asOf: "2026-11-08T10:00:00.000Z",
    adoption: { model: "ROLLING", ruleSnapshotVersion: "rules-v4" },
    trades,
    pagination: { limit: 50, hasMore: nextCursor !== null, nextCursor },
  };
}

/** The JSON body of a recorded request; throws when the request had none. */
export function bodyOf(init: RequestInit | undefined): Record<string, unknown> {
  if (typeof init?.body !== "string") throw new Error("Expected a JSON request body");
  return JSON.parse(init.body) as Record<string, unknown>;
}
