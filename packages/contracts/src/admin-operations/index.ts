import { z } from "zod";
import {
  ACCOUNT_LIFECYCLE_ERROR_CODES,
  EVALUATION_QUALIFICATION_STATUSES,
  accountLifecycleResultSchema,
} from "../account-lifecycle/index.js";
import {
  adminReasonSchema,
  decimalStringSchema,
  idempotencyKeySchema,
  isoInstantSchema,
  pageCursorSchema,
  percentAmountSchema,
  postgresUuidSchema,
  rollingPlanSchema,
  signedUsdAmountSchema,
  usdAmountSchema,
  versionStringSchema,
} from "../common/index.js";
import { TRADER_TRADE_CLOSE_REASONS } from "../trading/index.js";
import {
  AFFILIATE_WITHDRAWAL_ATTEMPT_OUTCOMES,
  AFFILIATE_WITHDRAWAL_STATUSES,
  affiliateCommissionEventViewSchema,
  affiliateWithdrawalViewSchema,
} from "../rolling-billing/index.js";

/**
 * Admin operations contracts (PV-ROLLING-MODEL-002 Phase 8, design 4.2, 5, 7): evaluation journey,
 * phase and attempt workspace, scoped trade history, review queue and versioned decision, boundary
 * day release, qualification reconciliation resolution, affiliate configuration and price
 * management. Request schemas are `.strict()`; none accepts a money, equity, reference, floor,
 * balance or PnL number the server must derive.
 *
 * Responses use the controller envelope `{ data, meta: { requestId } }` (see `apiSuccessSchema`).
 * Money is an exact decimal string; versions are decimal strings; instants are ISO date-times.
 */

// ------------------------------------------------------------------------------------ vocabularies

export const ADMIN_CHALLENGE_TYPES = ["ONE_STEP", "TWO_STEP"] as const;
/** `CHALLENGE_STATUSES` / `PHASE_STATUSES` of `challenge-domain.ts` (attempt statuses are the same set). */
export const ADMIN_CHALLENGE_STATUSES = [
  "PENDING_ACTIVATION",
  "ACTIVE",
  "PENDING_ADMIN_REVIEW",
  "HELD",
  "RESET_PENDING",
  "PASSED",
  "FAILED",
  "EXPIRED",
] as const;
export const ADMIN_PHASE_STATUSES = [
  "PENDING",
  "ACTIVE",
  "PENDING_ADMIN_REVIEW",
  "HELD",
  "RESET_PENDING",
  "PASSED",
  "FAILED",
  "EXPIRED",
] as const;
export const ADMIN_REVIEW_DECISIONS = ["APPROVE", "HOLD", "REJECT"] as const;
export const ADMIN_ORDER_STATUSES = [
  "PENDING",
  "ACCEPTED",
  "TRIGGERED",
  "FILLED",
  "CANCELLED",
  "REJECTED",
  "EXPIRED",
] as const;
export const ADMIN_POSITION_STATUSES = ["OPEN", "CLOSING", "CLOSED"] as const;
export const ADMIN_EXECUTION_TYPES = [
  "OPEN",
  "CLOSE",
  "PARTIAL_CLOSE",
  "SL",
  "TP",
  "LIQUIDATION",
] as const;
export const ADMIN_ORDER_TYPES = ["MARKET", "LIMIT", "STOP"] as const;
export const ADMIN_ORDER_SIDES = ["BUY", "SELL"] as const;
export const ADMIN_ACCOUNT_PURPOSES = ["CHALLENGE", "FUNDED", "COMPETITION"] as const;
/** Which tab sections the caller may see. A combined response never broadens access. */
export const ADMIN_SECTION_ACCESS = ["AVAILABLE", "FORBIDDEN", "UNAVAILABLE"] as const;
export const ADMIN_WORKSPACE_SECTIONS = [
  "SUMMARY",
  "TRADES",
  "ORDERS",
  "FILLS",
  "RISK",
  "QUALIFICATION",
  "REVIEW",
  "AUDIT",
] as const;
export type AdminWorkspaceSection = (typeof ADMIN_WORKSPACE_SECTIONS)[number];

const challengeTypeSchema = z.enum(ADMIN_CHALLENGE_TYPES);
const symbolSchema = z.string().regex(/^[A-Z0-9]{3,12}$/);
const sideSchema = z.enum(ADMIN_ORDER_SIDES);
const phaseNumberSchema = z.number().int().min(1).max(4);
const accountPublicIdSchema = z.string().min(1).max(64);
const ruleValueSchema = z.union([z.string().max(200), z.number(), z.boolean(), z.null()]);

/** Section availability keyed by workspace section; an absent section is `FORBIDDEN` to the client. */
export const adminSectionAccessSchema = z.partialRecord(
  z.enum(ADMIN_WORKSPACE_SECTIONS),
  z.enum(ADMIN_SECTION_ACCESS),
);
export type AdminSectionAccess = z.infer<typeof adminSectionAccessSchema>;

/** Rule/adoption provenance echoed on every page. */
export const adminAdoptionContextSchema = z
  .object({
    /** ROLLING for mapped lifecycle accounts; LEGACY keeps historical shapes. */
    model: z.enum(["ROLLING", "LEGACY", "NOT_APPLICABLE", "UNAVAILABLE"]),
    ruleSnapshotVersion: z.string().min(1).max(64).nullable(),
  })
  .strict();

// ----------------------------------------------------------------------- account/qualification parts

export const adminAccountSummarySchema = z
  .object({
    tradingAccountId: postgresUuidSchema,
    publicAccountId: accountPublicIdSchema,
    purpose: z.enum(ADMIN_ACCOUNT_PURPOSES),
    status: z.string().min(1).max(40),
    balance: signedUsdAmountSchema,
    equity: signedUsdAmountSchema.nullable(),
    realizedPnl: signedUsdAmountSchema,
    openPositions: z.number().int().min(0),
    overallFloor: signedUsdAmountSchema.nullable(),
    dailyFloor: signedUsdAmountSchema.nullable(),
    riskCapturedAt: isoInstantSchema.nullable(),
  })
  .strict();
export type AdminAccountSummary = z.infer<typeof adminAccountSummarySchema>;

export const adminQualificationSummarySchema = z
  .object({
    qualificationId: postgresUuidSchema,
    status: z.enum(EVALUATION_QUALIFICATION_STATUSES),
    /** Latest append-only reconciliation sequence (a REVIEW_REQUIRED resolution must echo it). */
    latestReconciliationSequence: z.number().int().min(1),
    reasonCode: z
      .string()
      .regex(/^[A-Z][A-Z0-9_]{0,63}$/)
      .nullable(),
    preLiquidationBalance: signedUsdAmountSchema.nullable(),
    postLiquidationBalance: signedUsdAmountSchema.nullable(),
    lifecycleVersion: versionStringSchema,
    recordedAt: isoInstantSchema,
  })
  .strict();
export type AdminQualificationSummary = z.infer<typeof adminQualificationSummarySchema>;

// -------------------------------------------------------------------------------- evaluation journey

export const adminAttemptSummarySchema = z
  .object({
    attemptId: postgresUuidSchema,
    attemptNumber: z.number().int().min(1),
    status: z.enum(ADMIN_PHASE_STATUSES),
    version: versionStringSchema,
    startedAt: isoInstantSchema.nullable(),
    endedAt: isoInstantSchema.nullable(),
    deadlineAt: isoInstantSchema.nullable(),
    tradingAccountId: postgresUuidSchema.nullable(),
    publicAccountId: accountPublicIdSchema.nullable(),
    /** True for every attempt that is not the phase's current one. Never hidden or merged. */
    historical: z.boolean(),
    qualification: adminQualificationSummarySchema.nullable(),
  })
  .strict();
export type AdminAttemptSummary = z.infer<typeof adminAttemptSummarySchema>;

export const adminPhaseSummarySchema = z
  .object({
    phaseId: postgresUuidSchema,
    phaseNumber: phaseNumberSchema,
    status: z.enum(ADMIN_PHASE_STATUSES),
    /** Rule snapshot of the purchased evaluation for this phase (immutable). */
    ruleSnapshotVersion: z.string().min(1).max(64).nullable(),
    attempts: z.array(adminAttemptSummarySchema).max(200),
  })
  .strict();
export type AdminPhaseSummary = z.infer<typeof adminPhaseSummarySchema>;

/**
 * GET /admin/traders/:traderId/evaluations/:challengeId (TRADER_360_READ). One validated
 * trader->challenge tuple. A phase that has not started is NOT in `phases` and is listed in
 * `notStartedPhaseNumbers`: no account, PnL or attempt is ever invented for it.
 */
export const adminEvaluationJourneySchema = z
  .object({
    traderId: postgresUuidSchema,
    challengeId: postgresUuidSchema,
    asOf: isoInstantSchema,
    plan: challengeTypeSchema,
    accountSize: usdAmountSchema,
    status: z.enum(ADMIN_CHALLENGE_STATUSES),
    currentPhaseNumber: phaseNumberSchema,
    totalPhases: phaseNumberSchema,
    adoption: adminAdoptionContextSchema,
    phases: z.array(adminPhaseSummarySchema).max(8),
    notStartedPhaseNumbers: z.array(phaseNumberSchema).max(4),
    sectionAccess: adminSectionAccessSchema,
    createdAt: isoInstantSchema,
    completedAt: isoInstantSchema.nullable(),
  })
  .strict();
export type AdminEvaluationJourney = z.infer<typeof adminEvaluationJourneySchema>;

// --------------------------------------------------------------------------------- phase workspace

export const adminReviewEvidenceSchema = z
  .object({
    reviewRequestId: postgresUuidSchema.nullable(),
    status: z.enum(ADMIN_PHASE_STATUSES),
    attemptVersion: versionStringSchema,
    requestedAt: isoInstantSchema.nullable(),
    /** Immutable eligibility snapshot values the decision is based on (strings or null). */
    eligibilitySnapshot: z.record(z.string(), ruleValueSchema),
    history: z
      .array(
        z
          .object({
            reviewId: postgresUuidSchema,
            decision: z.enum(ADMIN_REVIEW_DECISIONS),
            adminId: postgresUuidSchema,
            reason: z.string().max(2000),
            notes: z.string().max(2000).nullable(),
            createdAt: isoInstantSchema,
          })
          .strict(),
      )
      .max(200),
  })
  .strict();
export type AdminReviewEvidence = z.infer<typeof adminReviewEvidenceSchema>;

/**
 * GET /admin/traders/:traderId/evaluations/:challengeId/phases/:phaseNumber/attempts/:attemptId.
 * One joined trader->challenge->phase->attempt->account tuple; the header always names all of it.
 * Sections the caller may not read are `FORBIDDEN` in `sectionAccess` and `null` here.
 */
export const adminPhaseWorkspaceSchema = z
  .object({
    header: z
      .object({
        traderId: postgresUuidSchema,
        challengeId: postgresUuidSchema,
        phaseId: postgresUuidSchema,
        phaseNumber: phaseNumberSchema,
        attemptId: postgresUuidSchema,
        attemptNumber: z.number().int().min(1),
        tradingAccountId: postgresUuidSchema.nullable(),
        publicAccountId: accountPublicIdSchema.nullable(),
        plan: challengeTypeSchema,
        accountSize: usdAmountSchema,
      })
      .strict(),
    asOf: isoInstantSchema,
    historical: z.boolean(),
    attemptStatus: z.enum(ADMIN_PHASE_STATUSES),
    attemptVersion: versionStringSchema,
    adoption: adminAdoptionContextSchema,
    ruleSnapshot: z.record(z.string(), ruleValueSchema),
    sectionAccess: adminSectionAccessSchema,
    summary: adminAccountSummarySchema.nullable(),
    lifecycle: accountLifecycleResultSchema.nullable(),
    qualification: adminQualificationSummarySchema.nullable(),
    review: adminReviewEvidenceSchema.nullable(),
    /** Next consequence of an approval, spelled out for the reviewer (server text key). */
    approvalConsequence: z
      .enum(["ADVANCE_TO_NEXT_PHASE", "FINAL_APPROVAL_REQUIRES_PAID_FUNDED_ACTIVATION", "NONE"])
      .nullable(),
  })
  .strict();
export type AdminPhaseWorkspace = z.infer<typeof adminPhaseWorkspaceSchema>;

// ----------------------------------------------------------------------------------- trade history

/** Query of GET /admin/traders/:traderId/trade-history and /admin/accounts/:accountId/trade-history. */
export const adminTradeHistoryQuerySchema = z
  .object({
    plan: challengeTypeSchema.optional(),
    phaseNumber: z.coerce.number().int().min(1).max(4).optional(),
    attemptId: postgresUuidSchema.optional(),
    accountId: postgresUuidSchema.optional(),
    symbol: symbolSchema.optional(),
    side: sideSchema.optional(),
    orderStatus: z.enum(ADMIN_ORDER_STATUSES).optional(),
    positionStatus: z.enum(ADMIN_POSITION_STATUSES).optional(),
    executionType: z.enum(ADMIN_EXECUTION_TYPES).optional(),
    closeReason: z.enum(TRADER_TRADE_CLOSE_REASONS).optional(),
    /** Inclusive UTC bounds on the position's closedAt. */
    from: isoInstantSchema.optional(),
    to: isoInstantSchema.optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    cursor: pageCursorSchema.optional(),
  })
  .strict();
export type AdminTradeHistoryQuery = z.input<typeof adminTradeHistoryQuerySchema>;

export const adminTradeExecutionSchema = z
  .object({
    id: postgresUuidSchema,
    orderId: postgresUuidSchema.nullable(),
    executionType: z.enum(ADMIN_EXECUTION_TYPES),
    side: sideSchema,
    volume: decimalStringSchema,
    executionPrice: decimalStringSchema,
    commission: decimalStringSchema,
    swap: decimalStringSchema,
    /** Null = unknown legacy evidence; never zero-substituted. May be negative. */
    grossRealizedPnl: decimalStringSchema.nullable(),
    netRealizedPnl: decimalStringSchema.nullable(),
    closeReason: z.enum(TRADER_TRADE_CLOSE_REASONS).nullable(),
    executedAt: isoInstantSchema,
  })
  .strict();
export type AdminTradeExecution = z.infer<typeof adminTradeExecutionSchema>;

export const adminTradeItemSchema = z
  .object({
    tradeId: postgresUuidSchema,
    scope: z
      .object({
        tradingAccountId: postgresUuidSchema,
        publicAccountId: accountPublicIdSchema,
        challengeId: postgresUuidSchema.nullable(),
        phaseNumber: phaseNumberSchema.nullable(),
        attemptId: postgresUuidSchema.nullable(),
        attemptNumber: z.number().int().min(1).nullable(),
      })
      .strict(),
    symbol: symbolSchema,
    side: sideSchema,
    positionStatus: z.enum(ADMIN_POSITION_STATUSES),
    initialVolume: decimalStringSchema,
    closedVolume: decimalStringSchema.nullable(),
    entryPrice: decimalStringSchema,
    averageExitPrice: decimalStringSchema.nullable(),
    grossRealizedPnl: decimalStringSchema.nullable(),
    netRealizedPnl: decimalStringSchema.nullable(),
    commission: decimalStringSchema.nullable(),
    swap: decimalStringSchema.nullable(),
    openedAt: isoInstantSchema,
    closedAt: isoInstantSchema.nullable(),
    closeReason: z.enum(TRADER_TRADE_CLOSE_REASONS).nullable(),
    executionCount: z.number().int().min(0),
    executions: z.array(adminTradeExecutionSchema).max(500),
  })
  .strict();
export type AdminTradeItem = z.infer<typeof adminTradeItemSchema>;

/**
 * Timestamp+ID ordered trade page (`closedAt DESC, id DESC`; `nextCursor` encodes the last pair).
 * `scope` identifies what was queried; `adoption` carries the applicable rule/adoption version.
 */
export const adminTradeHistoryPageSchema = z
  .object({
    scope: z
      .object({
        kind: z.enum(["TRADER", "ACCOUNT"]),
        traderId: postgresUuidSchema.nullable(),
        accountId: postgresUuidSchema.nullable(),
      })
      .strict(),
    asOf: isoInstantSchema,
    adoption: adminAdoptionContextSchema,
    trades: z.array(adminTradeItemSchema).max(100),
    pagination: z
      .object({
        limit: z.number().int().min(1).max(100),
        hasMore: z.boolean(),
        nextCursor: pageCursorSchema.nullable(),
      })
      .strict()
      .refine((page) => page.hasMore === (page.nextCursor !== null), {
        message: "nextCursor is present exactly when hasMore",
      }),
  })
  .strict();
export type AdminTradeHistoryPage = z.infer<typeof adminTradeHistoryPageSchema>;

// -------------------------------------------------------------------------------------- review queue

export const ADMIN_REVIEW_QUEUE_STATUSES = [
  "PENDING_ADMIN_REVIEW",
  "HELD",
  "PASSED",
  "FAILED",
  "EXPIRED",
] as const;

/** Query of GET /admin/challenge-reviews (extends the Phase 6 queue filter; offset paging kept). */
export const adminReviewQueueQuerySchema = z
  .object({
    status: z.enum(ADMIN_REVIEW_QUEUE_STATUSES).optional(),
    plan: challengeTypeSchema.optional(),
    phaseNumber: z.coerce.number().int().min(1).max(4).optional(),
    traderId: postgresUuidSchema.optional(),
    challengeId: postgresUuidSchema.optional(),
    search: z.string().trim().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(25),
    offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  })
  .strict();
export type AdminReviewQueueQuery = z.input<typeof adminReviewQueueQuerySchema>;

export const adminReviewSummarySchema = z
  .object({
    attemptId: postgresUuidSchema,
    challengeId: postgresUuidSchema,
    publicAccountId: accountPublicIdSchema,
    challengeType: challengeTypeSchema,
    phaseId: postgresUuidSchema,
    phaseNumber: phaseNumberSchema,
    attemptNumber: z.number().int().min(1),
    tradingAccountId: postgresUuidSchema.nullable(),
    qualificationId: postgresUuidSchema.nullable(),
    qualificationStatus: z.enum(EVALUATION_QUALIFICATION_STATUSES).nullable(),
    latestReconciliationSequence: z.number().int().min(1).nullable(),
    accountSize: z.string().regex(/^\d+(?:\.\d+)?$/),
    userId: postgresUuidSchema,
    traderName: z.string().max(200).nullable(),
    traderEmail: z.string().max(320),
    status: z.enum(ADMIN_PHASE_STATUSES),
    /** Attempt version (decimal string): the fence of the versioned decision. */
    version: versionStringSchema,
    /** Lifecycle version of a mapped (rolling) attempt; null for legacy attempts. */
    lifecycleVersion: versionStringSchema.nullable(),
    requestedAt: isoInstantSchema,
    totalNetProfit: decimalStringSchema.nullable(),
    profitTargetPct: decimalStringSchema.nullable(),
    consistencyPct: decimalStringSchema.nullable(),
    settledBalance: decimalStringSchema.nullable(),
  })
  .strict();
export type AdminReviewSummary = z.infer<typeof adminReviewSummarySchema>;

export const adminReviewQueueSchema = z
  .object({
    items: z.array(adminReviewSummarySchema).max(100),
    pagination: z
      .object({
        limit: z.number().int().min(1).max(100),
        offset: z.number().int().min(0),
        hasMore: z.boolean(),
      })
      .strict(),
  })
  .strict();
export type AdminReviewQueue = z.infer<typeof adminReviewQueueSchema>;

/** GET /admin/challenge-reviews/:attemptId. Versions and history come from one snapshot. */
export const adminReviewDetailSchema = adminReviewSummarySchema
  .extend({
    trader: z
      .object({
        userId: postgresUuidSchema,
        name: z.string().max(200).nullable(),
        email: z.string().max(320),
      })
      .strict(),
    eligibilitySnapshot: z.record(z.string(), ruleValueSchema),
    reviewHistory: adminReviewEvidenceSchema.shape.history,
  })
  .strict();
export type AdminReviewDetail = z.infer<typeof adminReviewDetailSchema>;

/**
 * POST /admin/challenge-reviews/:attemptId/decision (versioned). `expectedAttemptVersion` is the
 * attempt `version` the reviewer saw; `expectedLifecycleVersion` is required for a rolling attempt
 * and omitted for a legacy one. A different body is a different fingerprint; a version conflict
 * needs a refresh and explicit reconfirmation with a new key.
 */
export const adminReviewDecisionRequestSchema = z
  .object({
    decision: z.enum(ADMIN_REVIEW_DECISIONS),
    reason: z.string().trim().min(1).max(2000),
    notes: z.string().trim().max(2000).optional(),
    idempotencyKey: postgresUuidSchema,
    expectedAttemptVersion: versionStringSchema,
    expectedLifecycleVersion: versionStringSchema.optional(),
    /** The phase the reviewer approved: a phase-1 decision can never advance phase 2. */
    expectedPhaseNumber: phaseNumberSchema,
  })
  .strict();
export type AdminReviewDecisionRequest = z.infer<typeof adminReviewDecisionRequestSchema>;

/** `ChallengeReviewResult` of the decision route (`basePublicNumber` as string). */
export const adminReviewDecisionResultSchema = z
  .object({
    reviewId: postgresUuidSchema,
    decision: z.enum(ADMIN_REVIEW_DECISIONS),
    replayed: z.boolean(),
    lifecycle: z
      .object({
        challengeId: postgresUuidSchema,
        phaseId: postgresUuidSchema,
        attemptId: postgresUuidSchema,
        tradingAccountId: postgresUuidSchema,
        challengeStatus: z.enum(ADMIN_CHALLENGE_STATUSES),
        phaseStatus: z.enum(ADMIN_PHASE_STATUSES),
        attemptStatus: z.enum(ADMIN_PHASE_STATUSES),
        tradingAccountStatus: z.string().min(1).max(40),
        challengeType: challengeTypeSchema,
        accountSize: z.string().regex(/^\d+(?:\.\d+)?$/),
        ruleSnapshot: z.unknown(),
        ruleSnapshotVersion: z.union([z.string().max(64), z.number().int()]).nullable(),
        phaseNumber: phaseNumberSchema,
        attemptNumber: z.number().int().min(1),
        basePublicNumber: z.string().regex(/^\d{1,18}$/),
        publicAccountId: accountPublicIdSchema,
        startedAt: isoInstantSchema.nullable(),
        deadlineAt: isoInstantSchema.nullable(),
      })
      .strict(),
  })
  .strict();
export type AdminReviewDecisionResult = z.infer<typeof adminReviewDecisionResultSchema>;

// -------------------------------------------------------------------------- qualification resolve

/**
 * POST /admin/challenge-reviews/:attemptId/reconciliation/resolve (CHALLENGE_REVIEW_DECIDE, scoped
 * reauth EVALUATION_RECONCILIATION_RESOLVE). It re-runs the proof; no editable money, target, risk
 * status or liquidation fact exists in this body. Header `Idempotency-Key` is also required.
 */
export const qualificationResolveRequestSchema = z
  .object({
    qualificationId: postgresUuidSchema,
    expectedLifecycleVersion: versionStringSchema,
    expectedReconciliationSequence: z.number().int().min(1),
    reason: adminReasonSchema,
    idempotencyKey: idempotencyKeySchema,
  })
  .strict();
export type QualificationResolveRequest = z.infer<typeof qualificationResolveRequestSchema>;

/**
 * Append-only outcome. `appended` is false when the proof still cannot be reconstructed (the row
 * stays REVIEW_REQUIRED or RISK_BLOCKED and `investigationPath` links the evidence); success is a
 * RECONCILED row, never an automatic approval, advance or Funded grant.
 */
export const qualificationResolveResultSchema = z
  .object({
    qualificationId: postgresUuidSchema,
    attemptId: postgresUuidSchema,
    appended: z.boolean(),
    status: z.enum(EVALUATION_QUALIFICATION_STATUSES),
    sequence: z.number().int().min(1),
    reasonCode: z
      .string()
      .regex(/^[A-Z][A-Z0-9_]{0,63}$/)
      .nullable(),
    preLiquidationBalance: signedUsdAmountSchema.nullable(),
    postLiquidationBalance: signedUsdAmountSchema.nullable(),
    lifecycleVersion: versionStringSchema,
    recordedAt: isoInstantSchema,
    investigationPath: z.string().startsWith("/").max(300).nullable(),
    replayed: z.boolean(),
  })
  .strict();
export type QualificationResolveResult = z.infer<typeof qualificationResolveResultSchema>;

// ------------------------------------------------------------------------------ boundary-day release

export const boundaryDayParamSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/**
 * POST /admin/accounts/:id/boundary-days/:day/release (ACCOUNT_OPERATIONS_MANAGE, scoped reauth
 * RISK_BOUNDARY_DAY_RELEASE). NO reference, equity, floor or balance number is accepted. Flat
 * evidence only is releasable now: an exposed capture is refused. `expectedFenceId` and
 * `expectedLifecycleVersion` are re-checked under locks. `idempotencyKey` is 8..200 characters.
 */
export const boundaryDayReleaseRequestSchema = z
  .object({
    captureId: postgresUuidSchema,
    quoteIds: z.array(postgresUuidSchema).max(50).optional(),
    expectedFenceId: postgresUuidSchema,
    expectedLifecycleVersion: versionStringSchema.optional(),
    reason: adminReasonSchema,
    idempotencyKey: z.string().min(8).max(200),
  })
  .strict();
export type BoundaryDayReleaseRequest = z.infer<typeof boundaryDayReleaseRequestSchema>;

/** Result (the `account_day_boundary_releases` row); a replay returns the original release. */
export const boundaryDayReleaseResultSchema = z
  .object({
    releaseId: postgresUuidSchema,
    tradingAccountId: postgresUuidSchema,
    brokerTradingDay: boundaryDayParamSchema,
    evidenceCaptureId: postgresUuidSchema,
    dailyRiskStateId: postgresUuidSchema,
    auditEventId: postgresUuidSchema,
    /** Evidence mode the release used (flat capture only for now). */
    evidence: z.literal("VERIFIED_FLAT"),
    createdAt: isoInstantSchema,
    replayed: z.boolean(),
  })
  .strict();
export type BoundaryDayReleaseResult = z.infer<typeof boundaryDayReleaseResultSchema>;

export const BOUNDARY_DAY_STATES = ["BLOCKED", "RELEASED"] as const;
export const BOUNDARY_DAY_EVIDENCE = ["FLAT", "EXPOSED", "UNAVAILABLE"] as const;
export const BOUNDARY_RELEASE_ELIGIBILITY_REASONS = [
  "FLAT_EVIDENCE_VERIFIED",
  "EXPOSED_PROOF_UNAVAILABLE",
  "CAPTURE_UNAVAILABLE",
  "PERMANENT_BLOCK",
  "MODE_UNSUPPORTED",
  "ALREADY_RELEASED",
] as const;

/** One boundary day of an account, from durable evidence (0060 tables and the capture). */
export const boundaryDayItemSchema = z
  .object({
    day: boundaryDayParamSchema,
    state: z.enum(BOUNDARY_DAY_STATES),
    /** The capture the release names; null when no capture exists. */
    captureId: postgresUuidSchema.nullable(),
    /** The day authority fence to echo as `expectedFenceId`; only a BLOCKED day carries one. */
    expectedFenceId: postgresUuidSchema.nullable(),
    evidence: z.enum(BOUNDARY_DAY_EVIDENCE),
    blockedReason: z.string().max(200).nullable(),
    /** Position count captured at the boundary (flat evidence is exactly zero). */
    capturedOpenPositions: z.number().int().min(0).nullable(),
    /** The captured closed balance (evidence value, never a typed or computed number). */
    closedBalance: signedUsdAmountSchema.nullable(),
    capturedAt: isoInstantSchema.nullable(),
    releasable: z.boolean(),
    releaseReason: z.enum(BOUNDARY_RELEASE_ELIGIBILITY_REASONS),
    release: z
      .object({
        releaseId: postgresUuidSchema,
        adminId: postgresUuidSchema,
        auditEventId: postgresUuidSchema,
        createdAt: isoInstantSchema,
      })
      .strict()
      .nullable(),
  })
  .strict();
export type BoundaryDayItem = z.infer<typeof boundaryDayItemSchema>;

/** GET /admin/accounts/:id/boundary-days (ACCOUNT_OPERATIONS_READ). Read-only, newest day first. */
export const boundaryDayListSchema = z
  .object({
    accountId: postgresUuidSchema,
    asOf: isoInstantSchema,
    days: z.array(boundaryDayItemSchema).max(200),
  })
  .strict();
export type BoundaryDayList = z.infer<typeof boundaryDayListSchema>;

/**
 * Server settlement facts added to each item of GET /admin/payouts (`DrizzleUniversalPayoutService
 * .adminQueue`): the authoritative PAID count of the payout's funded account and the Phase 7
 * settlement mode, so the Admin never derives either from a paginated list. `settlementMode` is the
 * mode the NEXT payout of a lifecycle-mapped account follows (FULL for the first five); null for an
 * unmapped (legacy) account. `requestSettlementMode` is the mode recorded in the request snapshot.
 */
export const adminPayoutSettlementFactsSchema = z
  .object({
    paidPayoutCount: z.number().int().min(0),
    settlementMode: z.enum(["FULL", "PARTIAL"]).nullable(),
    requestSettlementMode: z.enum(["FULL", "PARTIAL"]).nullable(),
  })
  .strict();
export type AdminPayoutSettlementFacts = z.infer<typeof adminPayoutSettlementFactsSchema>;

export const BOUNDARY_RELEASE_ERROR_CODES = [
  "BOUNDARY_RELEASE_ARGUMENTS_INVALID",
  "BOUNDARY_RELEASE_ACCOUNT_UNKNOWN",
  "BOUNDARY_RELEASE_IDEMPOTENCY_CONFLICT",
  ...ACCOUNT_LIFECYCLE_ERROR_CODES,
] as const;

// ---------------------------------------------------------------------------- affiliate configuration

const versionNumberSchema = z.number().int().min(0).max(2_147_483_647);
/** 0..100 inclusive with at most eight decimals; compared as text, never as a float. */
export const commissionRatePctSchema = z
  .string()
  .regex(/^(?:100(?:\.0{1,8})?|(?:\d|[1-9]\d)(?:\.\d{1,8})?)$/);

export const adminAffiliateDirectoryEntrySchema = z
  .object({
    affiliateId: postgresUuidSchema,
    userId: postgresUuidSchema,
    status: z.enum(["ACTIVE", "INACTIVE"]),
    lifetimeRenewals: z.string().regex(/^(0|[1-9]\d{0,17})$/),
    achievedTier: z.number().int().min(0).max(7),
    tierRate: percentAmountSchema,
    /** Lifetime renewals needed for the next tier; null at the top tier. */
    nextThreshold: z
      .string()
      .regex(/^[1-9]\d{0,17}$/)
      .nullable(),
    commissionRecognized: usdAmountSchema,
    withdrawalReserved: usdAmountSchema,
    withdrawalPaid: usdAmountSchema,
    available: usdAmountSchema,
    codeCount: z.number().int().min(0),
  })
  .strict();
export type AdminAffiliateDirectoryEntry = z.infer<typeof adminAffiliateDirectoryEntrySchema>;

/** GET /admin/affiliates?limit= (AFFILIATES_READ). */
export const adminAffiliateDirectoryQuerySchema = z
  .object({ limit: z.coerce.number().int().min(1).max(200).default(100) })
  .strict();
export const adminAffiliateDirectorySchema = z.array(adminAffiliateDirectoryEntrySchema).max(200);

export const adminAffiliateCodeSchema = z
  .object({
    id: postgresUuidSchema,
    affiliateId: postgresUuidSchema,
    code: z.string().min(1).max(100),
    status: z.enum(["ACTIVE", "INACTIVE"]),
  })
  .strict();
export type AdminAffiliateCode = z.infer<typeof adminAffiliateCodeSchema>;
/** GET /admin/affiliates/codes?limit=. */
export const adminAffiliateCodeListSchema = z.array(adminAffiliateCodeSchema).max(200);

/** GET /admin/affiliates/:id. */
export const adminAffiliateProfileSchema = z
  .object({
    affiliate: adminAffiliateDirectoryEntrySchema,
    codes: z.array(adminAffiliateCodeSchema).max(200),
  })
  .strict();
export type AdminAffiliateProfile = z.infer<typeof adminAffiliateProfileSchema>;

export const affiliateOverrideVersionSchema = z
  .object({
    id: postgresUuidSchema,
    affiliateCodeId: postgresUuidSchema,
    versionNumber: versionNumberSchema,
    active: z.boolean(),
    /** Percent, 8 dp; null for a disabled version. */
    ratePct: percentAmountSchema.nullable(),
    effectiveFrom: isoInstantSchema,
    supersededAt: isoInstantSchema.nullable(),
    reason: z.string().max(1000),
    source: z.enum(["ADMIN", "PROFILE_ADOPTION"]),
    createdByAdminId: postgresUuidSchema.nullable(),
    auditEventId: postgresUuidSchema.nullable(),
  })
  .strict();
export type AffiliateOverrideVersion = z.infer<typeof affiliateOverrideVersionSchema>;

/** GET /admin/affiliates/codes/:codeId/commission-settings. First purchase and reactivation are protected. */
export const adminCodeCommissionSettingsSchema = z
  .object({
    code: adminAffiliateCodeSchema,
    achievedTier: z.number().int().min(0).max(7),
    tierRate: percentAmountSchema,
    /** Effective ordinary-renewal rate for invoices issued now. */
    effectiveRate: percentAmountSchema,
    source: z.enum(["OVERRIDE", "TIER"]),
    currentVersion: versionNumberSchema,
    override: affiliateOverrideVersionSchema.nullable(),
    history: z.array(affiliateOverrideVersionSchema).max(500),
    protectedRates: z
      .object({ firstPurchase: percentAmountSchema, reactivation: percentAmountSchema })
      .strict(),
  })
  .strict();
export type AdminCodeCommissionSettings = z.infer<typeof adminCodeCommissionSettingsSchema>;

/**
 * PUT /admin/affiliates/codes/:codeId/commission-settings (AFFILIATE_COMMISSION_MANAGE, reauth
 * AFFILIATE_COMMISSION_CHANGE, header Idempotency-Key). `ratePct` 0..100 sets an ordinary override,
 * `null` disables it. Newly issued invoices only; protected 40/10 rates cannot be addressed.
 */
export const adminCommissionOverrideRequestSchema = z
  .object({
    ratePct: commissionRatePctSchema.nullable(),
    reason: adminReasonSchema,
    /** The override's current version number (0 when the code has none). */
    expectedVersion: versionNumberSchema,
  })
  .strict();
export type AdminCommissionOverrideRequest = z.infer<typeof adminCommissionOverrideRequestSchema>;

// -- D10 discount configuration. Every field is optional/nullable: unset is NOT zero, NOT false.

export const AFFILIATE_DISCOUNT_STATUSES = ["DRAFT", "ACTIVE", "SUPERSEDED", "DISABLED"] as const;
export const AFFILIATE_DISCOUNT_TYPES = ["PERCENTAGE", "FIXED"] as const;
export const AFFILIATE_DISCOUNT_CAP_KINDS = ["NONE", "USD_MAX"] as const;
export const AFFILIATE_DISCOUNT_PURPOSES = ["PURCHASE", "RENEWAL", "REACTIVATION"] as const;

const nonNegativeDecimalText = z
  .string()
  .trim()
  .regex(/^\d{1,16}(\.\d{1,16})?$/);

export const affiliateDiscountFieldsSchema = z
  .object({
    discountType: z.enum(AFFILIATE_DISCOUNT_TYPES).nullable().optional(),
    value: nonNegativeDecimalText.nullable().optional(),
    capKind: z.enum(AFFILIATE_DISCOUNT_CAP_KINDS).nullable().optional(),
    capUsd: nonNegativeDecimalText.nullable().optional(),
    validFrom: isoInstantSchema.nullable().optional(),
    validUntil: isoInstantSchema.nullable().optional(),
    eligiblePlans: z.array(rollingPlanSchema).max(2).nullable().optional(),
    eligibleSizes: z
      .array(
        z
          .string()
          .trim()
          .regex(/^\d{1,12}$/),
      )
      .max(5)
      .nullable()
      .optional(),
    eligiblePurposes: z.array(z.enum(AFFILIATE_DISCOUNT_PURPOSES)).max(3).nullable().optional(),
  })
  .strict();
export type AffiliateDiscountFields = z.infer<typeof affiliateDiscountFieldsSchema>;

/** POST /admin/affiliate-discounts/drafts and POST /admin/affiliates/codes/:codeId/discount-settings/drafts. */
export const affiliateDiscountDraftRequestSchema = z
  .object({
    fields: affiliateDiscountFieldsSchema,
    reason: adminReasonSchema,
    /** The highest version number of the scope so far (0 when none). */
    expectedLatestVersion: versionNumberSchema,
  })
  .strict();
export type AffiliateDiscountDraftRequest = z.infer<typeof affiliateDiscountDraftRequestSchema>;

/** PATCH .../drafts/:id. */
export const affiliateDiscountDraftPatchRequestSchema = z
  .object({ fields: affiliateDiscountFieldsSchema, reason: adminReasonSchema.optional() })
  .strict();
export type AffiliateDiscountDraftPatchRequest = z.infer<
  typeof affiliateDiscountDraftPatchRequestSchema
>;

/** POST .../preview (global and per-code) and the category-policy preview: `{ id }` of the draft. */
export const adminDraftReferenceRequestSchema = z.object({ id: postgresUuidSchema }).strict();
export type AdminDraftReferenceRequest = z.infer<typeof adminDraftReferenceRequestSchema>;

/** POST .../:id/activate (reauth AFFILIATE_DISCOUNT_CHANGE / AFFILIATE_CATEGORY_POLICY_ACTIVATE). */
export const adminActivationRequestSchema = z
  .object({
    reason: adminReasonSchema,
    /** The version number being replaced, or null when nothing is active. */
    expectedActiveVersion: versionNumberSchema.nullable(),
  })
  .strict();
export type AdminActivationRequest = z.infer<typeof adminActivationRequestSchema>;

/** POST .../:id/disable. */
export const adminDisableRequestSchema = z.object({ reason: adminReasonSchema }).strict();
export type AdminDisableRequest = z.infer<typeof adminDisableRequestSchema>;

/** `DiscountVersionView` (an unset field stays null). */
export const affiliateDiscountVersionSchema = z
  .object({
    id: postgresUuidSchema,
    scope: z.enum(["GLOBAL", "CODE"]),
    affiliateCodeId: postgresUuidSchema.nullable(),
    versionNumber: versionNumberSchema,
    status: z.enum(AFFILIATE_DISCOUNT_STATUSES),
    discountType: z.enum(AFFILIATE_DISCOUNT_TYPES).nullable(),
    value: decimalStringSchema.nullable(),
    capKind: z.enum(AFFILIATE_DISCOUNT_CAP_KINDS).nullable(),
    capUsd: decimalStringSchema.nullable(),
    validFrom: isoInstantSchema.nullable(),
    validUntil: isoInstantSchema.nullable(),
    eligiblePlans: z.array(rollingPlanSchema).nullable(),
    /** Account sizes as integer or `NUMERIC(24,8)` text, e.g. `10000.00000000`. */
    eligibleSizes: z.array(z.string().regex(/^\d{1,12}(?:\.\d{1,8})?$/)).nullable(),
    eligiblePurposes: z.array(z.enum(AFFILIATE_DISCOUNT_PURPOSES)).nullable(),
    reason: z.string().max(1000),
    draftedByAdminId: postgresUuidSchema,
    activatedByAdminId: postgresUuidSchema.nullable(),
    activationAuditEventId: postgresUuidSchema.nullable(),
    createdAt: isoInstantSchema,
    activatedAt: isoInstantSchema.nullable(),
    supersededAt: isoInstantSchema.nullable(),
  })
  .strict();
export type AffiliateDiscountVersion = z.infer<typeof affiliateDiscountVersionSchema>;
/** GET /admin/affiliate-discounts and GET /admin/affiliates/codes/:codeId/discount-settings (newest first). */
export const affiliateDiscountVersionListSchema = z.array(affiliateDiscountVersionSchema).max(500);

export const affiliateDiscountPreviewLineSchema = z
  .object({
    plan: rollingPlanSchema,
    size: z.string().regex(/^\d{1,12}(?:\.\d{1,8})?$/),
    purpose: z.enum(AFFILIATE_DISCOUNT_PURPOSES),
    listPrice: usdAmountSchema,
    candidateDiscount: usdAmountSchema,
    /** Higher actual USD discount wins; no stacking. */
    winningSource: z.enum(["NONE", "AFFILIATE_GLOBAL", "AFFILIATE_CODE"]),
    winningDiscount: usdAmountSchema,
    net: usdAmountSchema,
    commissionBasis: usdAmountSchema,
  })
  .strict();

/** `DiscountPreview`: incomplete names every missing D10 field; complete lists one-week lines. */
export const affiliateDiscountPreviewSchema = z.discriminatedUnion("complete", [
  z
    .object({ complete: z.literal(false), missing: z.array(z.string().min(1).max(60)).max(20) })
    .strict(),
  z
    .object({
      complete: z.literal(true),
      lines: z.array(affiliateDiscountPreviewLineSchema).max(60),
      unsafe: z
        .array(
          z
            .object({
              plan: z.string().max(20),
              size: z.string().max(40),
              detail: z.string().max(300),
            })
            .strict(),
        )
        .max(60),
    })
    .strict(),
]);
export type AffiliateDiscountPreview = z.infer<typeof affiliateDiscountPreviewSchema>;

// -- D18 category policy. Unset (null) is distinct from false and from any value.

export const AFFILIATE_CATEGORY_POLICY_STATUSES = ["DRAFT", "ACTIVE", "SUPERSEDED"] as const;
export const AFFILIATE_FIRST_FUNDED_ACTIVATION_CATEGORIES = [
  "FIRST_PURCHASE",
  "ORDINARY_RENEWAL",
  "REACTIVATION",
] as const;

const allocationPartSchema = z
  .object({
    category: z.enum(["FIRST_PURCHASE", "ORDINARY_RENEWAL"]),
    weeks: z.number().int().min(1).max(52),
  })
  .strict();
/** `{ "2": [{category, weeks}, ...], "3": [...] }`; a key may stay absent. */
export const multiweekAllocationSchema = z.record(
  z.string().regex(/^[1-9]\d?$/),
  z.array(allocationPartSchema).min(1).max(8),
);

export const affiliateCategoryPolicyValuesSchema = z
  .object({
    multiweekFirstPurchaseAllocation: multiweekAllocationSchema.nullable().optional(),
    firstFundedActivationCategory: z
      .enum(AFFILIATE_FIRST_FUNDED_ACTIVATION_CATEGORIES)
      .nullable()
      .optional(),
    reactivationCountsTowardRenewals: z.boolean().nullable().optional(),
  })
  .strict();
export type AffiliateCategoryPolicyValues = z.infer<typeof affiliateCategoryPolicyValuesSchema>;

/** POST /admin/affiliates/category-policy/drafts. */
export const affiliateCategoryPolicyDraftRequestSchema = z
  .object({
    values: affiliateCategoryPolicyValuesSchema,
    reason: adminReasonSchema,
    expectedLatestVersion: versionNumberSchema,
  })
  .strict();
export type AffiliateCategoryPolicyDraftRequest = z.infer<
  typeof affiliateCategoryPolicyDraftRequestSchema
>;

/** PATCH /admin/affiliates/category-policy/drafts/:id. */
export const affiliateCategoryPolicyPatchRequestSchema = z
  .object({ values: affiliateCategoryPolicyValuesSchema, reason: adminReasonSchema.optional() })
  .strict();
export type AffiliateCategoryPolicyPatchRequest = z.infer<
  typeof affiliateCategoryPolicyPatchRequestSchema
>;

/** `CategoryPolicyVersion`. */
export const affiliateCategoryPolicyVersionSchema = z
  .object({
    id: postgresUuidSchema,
    versionNumber: versionNumberSchema,
    status: z.enum(AFFILIATE_CATEGORY_POLICY_STATUSES),
    multiweekFirstPurchaseAllocation: multiweekAllocationSchema.nullable(),
    firstFundedActivationCategory: z.enum(AFFILIATE_FIRST_FUNDED_ACTIVATION_CATEGORIES).nullable(),
    reactivationCountsTowardRenewals: z.boolean().nullable(),
    reason: z.string().max(1000),
    draftedByAdminId: postgresUuidSchema,
    activatedByAdminId: postgresUuidSchema.nullable(),
    activationAuditEventId: postgresUuidSchema.nullable(),
    createdAt: isoInstantSchema,
    activatedAt: isoInstantSchema.nullable(),
    supersededAt: isoInstantSchema.nullable(),
  })
  .strict();
export type AffiliateCategoryPolicyVersion = z.infer<typeof affiliateCategoryPolicyVersionSchema>;

/** GET /admin/affiliates/category-policy: the active version (null when none) and the history. */
export const affiliateCategoryPolicyOverviewSchema = z
  .object({
    active: affiliateCategoryPolicyVersionSchema.nullable(),
    versions: z.array(affiliateCategoryPolicyVersionSchema).max(500),
  })
  .strict();
/** GET /admin/affiliates/category-policy/history. */
export const affiliateCategoryPolicyHistorySchema = z
  .array(affiliateCategoryPolicyVersionSchema)
  .max(500);

/** `CategoryPolicyPreview`: which gates the version leaves closed (the affected gated cases). */
export const affiliateCategoryPolicyPreviewSchema = z
  .object({
    multiweekAllocation: z
      .array(z.object({ weeks: z.number().int().min(2).max(4), configured: z.boolean() }).strict())
      .max(3),
    reactivationCountRuleSet: z.boolean(),
    firstFundedActivationCategorySet: z.boolean(),
    closedGates: z.array(z.string().min(1).max(100)).max(20),
  })
  .strict();
export type AffiliateCategoryPolicyPreview = z.infer<typeof affiliateCategoryPolicyPreviewSchema>;

// -- Ledger (GET /admin/affiliates/:id/ledger, AFFILIATES_READ) and withdrawal queue

/** Immutable net-basis commission ledger entry with server totals; append-only, newest first. */
export const adminAffiliateLedgerEntrySchema = affiliateCommissionEventViewSchema
  .extend({
    obligationId: postgresUuidSchema,
    affiliateCodeId: postgresUuidSchema,
    ledgerTransactionId: postgresUuidSchema.nullable(),
  })
  .strict();
export type AdminAffiliateLedgerEntry = z.infer<typeof adminAffiliateLedgerEntrySchema>;

export const adminAffiliateLedgerSchema = z
  .object({
    affiliateId: postgresUuidSchema,
    asOf: isoInstantSchema,
    currency: z.literal("USD"),
    totals: z
      .object({
        recognized: usdAmountSchema,
        available: usdAmountSchema,
        reserved: usdAmountSchema,
        paid: usdAmountSchema,
      })
      .strict(),
    entries: z.array(adminAffiliateLedgerEntrySchema).max(200),
    nextCursor: pageCursorSchema.nullable(),
  })
  .strict();
export type AdminAffiliateLedger = z.infer<typeof adminAffiliateLedgerSchema>;

/**
 * GET /admin/affiliates/:id/ledger query. `cursor` is the opaque `nextCursor` of the previous page
 * (recognizedAt + id keyset, newest first); the server refuses any other value.
 */
export const adminAffiliateLedgerQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(200).default(50),
    cursor: pageCursorSchema.optional(),
  })
  .strict();
export type AdminAffiliateLedgerQuery = z.input<typeof adminAffiliateLedgerQuerySchema>;

/** GET /admin/affiliates/withdrawals?status= (AFFILIATES_READ). */
export const adminWithdrawalListQuerySchema = z
  .object({ status: z.enum(AFFILIATE_WITHDRAWAL_STATUSES).optional() })
  .strict();
export const adminWithdrawalListSchema = z.array(affiliateWithdrawalViewSchema).max(200);

export const affiliateWithdrawalAttemptViewSchema = z
  .object({
    id: postgresUuidSchema,
    withdrawalId: postgresUuidSchema,
    attemptNumber: z.number().int().min(1),
    outcome: z.enum(AFFILIATE_WITHDRAWAL_ATTEMPT_OUTCOMES),
    providerReference: z.string().max(256).nullable(),
    evidenceFingerprint: z.string().regex(/^[0-9a-f]{64}$/),
    recordedByAdminId: postgresUuidSchema,
    recordedAt: isoInstantSchema,
  })
  .strict();
export type AffiliateWithdrawalAttemptView = z.infer<typeof affiliateWithdrawalAttemptViewSchema>;
/** GET /admin/affiliates/withdrawals/:id/attempts. Recorded evidence only: no automated sender. */
export const affiliateWithdrawalAttemptListSchema = z
  .array(affiliateWithdrawalAttemptViewSchema)
  .max(100);

/** POST /admin/affiliates/withdrawals/:id/decision (AFFILIATE_WITHDRAWALS_PROCESS). Staged until Phase 9. */
export const adminWithdrawalDecisionRequestSchema = z
  .object({
    action: z.enum(["APPROVE", "REJECT"]),
    reason: adminReasonSchema,
    expectedVersion: versionNumberSchema,
  })
  .strict();
export type AdminWithdrawalDecisionRequest = z.infer<typeof adminWithdrawalDecisionRequestSchema>;

/** POST /admin/affiliates/withdrawals/:id/attempts. Staged until Phase 9. */
export const adminWithdrawalAttemptRequestSchema = z
  .object({
    outcome: z.enum(AFFILIATE_WITHDRAWAL_ATTEMPT_OUTCOMES),
    providerReference: z.string().trim().min(1).max(256).optional(),
    evidenceFingerprint: z.string().regex(/^[0-9a-f]{64}$/),
    safeNote: z.string().trim().min(1).max(500).optional(),
  })
  .strict();
export type AdminWithdrawalAttemptRequest = z.infer<typeof adminWithdrawalAttemptRequestSchema>;

export const adminWithdrawalAttemptResultSchema = z
  .object({
    withdrawal: affiliateWithdrawalViewSchema,
    attempt: affiliateWithdrawalAttemptViewSchema,
    replayed: z.boolean(),
  })
  .strict();
export type AdminWithdrawalAttemptResult = z.infer<typeof adminWithdrawalAttemptResultSchema>;

// ------------------------------------------------------------------------------- subscription prices

const priceAccountSizeSchema = z.string().regex(/^\d{1,12}\.\d{8}$/);

/** `PublishedPrice`. `accountSize` is `NUMERIC(24,8)` text, e.g. `10000.00000000`. */
export const subscriptionPriceSchema = z
  .object({
    id: postgresUuidSchema,
    plan: rollingPlanSchema,
    accountSize: priceAccountSizeSchema,
    version: z.number().int().min(1),
    unitPrice: usdAmountSchema,
    effectiveFrom: isoInstantSchema,
    reason: z.string().max(1000),
  })
  .strict();
export type SubscriptionPrice = z.infer<typeof subscriptionPriceSchema>;

/** GET /admin/billing/prices (PRODUCTS_READ): the ten effective prices. */
export const subscriptionPriceListSchema = z.array(subscriptionPriceSchema).length(10);

export const subscriptionPriceHistoryEntrySchema = subscriptionPriceSchema
  .extend({ status: z.enum(["PUBLISHED", "RETIRED"]) })
  .strict();
/** GET /admin/billing/prices/:plan/:size/history (newest first). */
export const subscriptionPriceHistorySchema = z.array(subscriptionPriceHistoryEntrySchema).max(500);
export type SubscriptionPriceHistoryEntry = z.infer<typeof subscriptionPriceHistoryEntrySchema>;

/**
 * POST /admin/billing/prices (PRODUCTS_MANAGE, scoped reauth SUBSCRIPTION_PRICE_PUBLISH, header
 * Idempotency-Key). Strict exact price. Publication stays unavailable until a separately approved
 * policy exists; the client builds the preview/confirmation only. No issued invoice is repriced.
 */
export const subscriptionPricePublishRequestSchema = z
  .object({
    plan: rollingPlanSchema,
    size: priceAccountSizeSchema,
    unitPrice: z.string().regex(/^(?:0|[1-9]\d{0,15})\.\d{1,8}$/),
    reason: adminReasonSchema,
    /** The version the Admin saw as PUBLISHED. */
    expectedVersion: z.number().int().min(1),
  })
  .strict();
export type SubscriptionPricePublishRequest = z.infer<typeof subscriptionPricePublishRequestSchema>;

/** Publish response: the new PUBLISHED version. */
export const subscriptionPricePublishResultSchema = subscriptionPriceSchema;
export type SubscriptionPricePublishResult = SubscriptionPrice;
