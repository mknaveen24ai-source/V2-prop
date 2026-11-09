import { z } from "zod";
import { isoInstantSchema } from "../common/index.js";

/** Contract version of the lifecycle read DTO and of every lifecycle outbox envelope. */
export const ACCOUNT_LIFECYCLE_SCHEMA_VERSION = 1 as const;
/** `outbox_messages.aggregate_type` of lifecycle events. */
export const ACCOUNT_LIFECYCLE_OUTBOX_AGGREGATE_TYPE = "AccountLifecycle" as const;
/** Spec 4.3 and 11: the inactivity and the unpaid-expiry deadlines are 240 continuous hours. */
export const ACCOUNT_INACTIVITY_DURATION_HOURS = 240 as const;
export const ACCOUNT_INACTIVITY_DURATION_SECONDS = 864_000 as const;

// Vocabularies shared with the database schema files (kept equal by a parity test).
export const ACCOUNT_LIFECYCLE_SCOPES = ["EVALUATION", "FUNDED"] as const;
export const ACCOUNT_LIFECYCLE_STATES = [
  "PENDING_ACTIVATION",
  "OPEN",
  "COMPLETED",
  "PERMANENTLY_CLOSED",
] as const;
export const ACCOUNT_LIFECYCLE_TERMINAL_REASONS = [
  "INACTIVITY",
  "UNPAID_EXPIRY",
  "RISK_BREACH",
] as const;
export const ACCOUNT_LIFECYCLE_HOLD_REASONS = [
  "SUBSCRIPTION_EXPIRY",
  "EVALUATION_QUALIFICATION",
  "PAYOUT_PROCEED_REQUIRED",
] as const;
export const ACCOUNT_LIFECYCLE_HOLD_STATUSES = ["ACTIVE", "RELEASED"] as const;
export const ACCOUNT_LIFECYCLE_HOLD_RELEASE_ACTORS = ["ADMIN", "SYSTEM"] as const;
export const ACCOUNT_ACTIVITY_SOURCE_TYPES = ["ORDER", "TRADE_EXECUTION"] as const;
export const ACCOUNT_ACTIVITY_EVENT_KINDS = [
  "ORDER_ACCEPTED",
  "TRADE_OPENED",
  "TRADE_CLOSED",
] as const;
export const ACCOUNT_ACTIVITY_ACTOR_CLASSES = ["TRADER", "TRADER_AUTOMATION"] as const;
export const ACCOUNT_LIQUIDATION_CAUSES = [
  "SUBSCRIPTION_EXPIRY",
  "EVALUATION_QUALIFICATION",
  "ACCOUNT_TERMINATION",
] as const;
export const ACCOUNT_LIQUIDATION_INTENT_STATES = [
  "REQUIRED",
  "CANCELLING",
  "CLOSING",
  "WAITING_EXECUTABLE_MARKET",
  "RETRY_REQUIRED",
  "RECONCILED",
] as const;
export const ACCOUNT_LIQUIDATION_ATTEMPT_OUTCOMES = [
  "PENDING",
  "SETTLED",
  "PARTIALLY_SETTLED",
  "FAILED",
] as const;
export const EVALUATION_QUALIFICATION_STATUSES = [
  "QUALIFIED_PENDING_LIQUIDATION",
  "RECONCILED",
  "REVIEW_REQUIRED",
  "RISK_BLOCKED",
] as const;
export const PAYOUT_SETTLEMENT_MODES = ["FULL", "PARTIAL"] as const;
export const PAYOUT_PROCEED_PAYOUT_STATUSES = ["PAID", "REJECTED", "CANCELLED"] as const;
export const ACCOUNT_LIFECYCLE_ADOPTION_DISPOSITIONS = ["ADOPTED", "QUARANTINED"] as const;
/** Derived from canonical paid coverage and the clock; not stored (spec 7.1, 16.1). */
export const ACCOUNT_SUBSCRIPTION_COVERAGES = ["PENDING", "ACTIVE", "EXPIRED", "ENDED"] as const;

/** The event names of transitions T01 to T15 (spec 7.3), carried as `outbox_messages.event_type`. */
export const ACCOUNT_LIFECYCLE_EVENT_NAMES = [
  "SubscriptionActivated",
  "SubscriptionExtended",
  "SubscriptionRenewed",
  "AccountSubscriptionExpired",
  "AccountLiquidationRequired",
  "AccountLiquidationReconciled",
  "AccountQualifyingActivityRecorded",
  "AccountPermanentlyClosed",
  "EvaluationQualified",
  "EvaluationLiquidationReconciled",
  "EvaluationPhaseAdvanced",
  "FundedSubscriptionActivationRequired",
  "FundedActivated",
  "PayoutRequested",
  "PayoutSettled",
  "PayoutProceedAuthorized",
] as const;

/** Safe public error codes. Append-only. */
export const ACCOUNT_LIFECYCLE_ERROR_CODES = [
  "ACCOUNT_LIFECYCLE_NOT_FOUND",
  "ACCOUNT_LIFECYCLE_UNAVAILABLE",
  "ACCOUNT_LIFECYCLE_VERSION_CONFLICT",
  "ACCOUNT_PENDING_ACTIVATION",
  "ACCOUNT_SUBSCRIPTION_EXPIRED",
  "ACCOUNT_INACTIVITY_DEADLINE_REACHED",
  "ACCOUNT_PERMANENTLY_CLOSED",
  "ACCOUNT_LIFECYCLE_COMPLETED",
  "ACCOUNT_LIQUIDATION_PENDING",
  "ACCOUNT_HOLD_ACTIVE",
  "PAYOUT_PROCEED_REQUIRED",
] as const;

export type AccountLifecycleScope = (typeof ACCOUNT_LIFECYCLE_SCOPES)[number];
export type AccountLifecycleState = (typeof ACCOUNT_LIFECYCLE_STATES)[number];
export type AccountLifecycleTerminalReason = (typeof ACCOUNT_LIFECYCLE_TERMINAL_REASONS)[number];
export type AccountLifecycleHoldReason = (typeof ACCOUNT_LIFECYCLE_HOLD_REASONS)[number];
export type AccountLifecycleHoldStatus = (typeof ACCOUNT_LIFECYCLE_HOLD_STATUSES)[number];
export type AccountLifecycleHoldReleaseActor =
  (typeof ACCOUNT_LIFECYCLE_HOLD_RELEASE_ACTORS)[number];
export type AccountActivitySourceType = (typeof ACCOUNT_ACTIVITY_SOURCE_TYPES)[number];
export type AccountActivityEventKind = (typeof ACCOUNT_ACTIVITY_EVENT_KINDS)[number];
export type AccountActivityActorClass = (typeof ACCOUNT_ACTIVITY_ACTOR_CLASSES)[number];
export type AccountLiquidationCause = (typeof ACCOUNT_LIQUIDATION_CAUSES)[number];
export type AccountLiquidationIntentState = (typeof ACCOUNT_LIQUIDATION_INTENT_STATES)[number];
export type AccountLiquidationAttemptOutcome =
  (typeof ACCOUNT_LIQUIDATION_ATTEMPT_OUTCOMES)[number];
export type EvaluationQualificationStatus = (typeof EVALUATION_QUALIFICATION_STATUSES)[number];
export type PayoutSettlementMode = (typeof PAYOUT_SETTLEMENT_MODES)[number];
export type PayoutProceedPayoutStatus = (typeof PAYOUT_PROCEED_PAYOUT_STATUSES)[number];
export type AccountLifecycleAdoptionDisposition =
  (typeof ACCOUNT_LIFECYCLE_ADOPTION_DISPOSITIONS)[number];
export type AccountSubscriptionCoverage = (typeof ACCOUNT_SUBSCRIPTION_COVERAGES)[number];
export type AccountLifecycleEventName = (typeof ACCOUNT_LIFECYCLE_EVENT_NAMES)[number];
export type AccountLifecycleErrorCode = (typeof ACCOUNT_LIFECYCLE_ERROR_CODES)[number];

export const accountLifecycleScopeSchema = z.enum(ACCOUNT_LIFECYCLE_SCOPES);
export const accountLifecycleStateSchema = z.enum(ACCOUNT_LIFECYCLE_STATES);
export const accountLifecycleTerminalReasonSchema = z.enum(ACCOUNT_LIFECYCLE_TERMINAL_REASONS);
export const accountLifecycleHoldReasonSchema = z.enum(ACCOUNT_LIFECYCLE_HOLD_REASONS);
export const accountLiquidationCauseSchema = z.enum(ACCOUNT_LIQUIDATION_CAUSES);
export const accountLiquidationIntentStateSchema = z.enum(ACCOUNT_LIQUIDATION_INTENT_STATES);
export const accountLifecycleEventNameSchema = z.enum(ACCOUNT_LIFECYCLE_EVENT_NAMES);
export const accountLifecycleErrorCodeSchema = z.enum(ACCOUNT_LIFECYCLE_ERROR_CODES);

const uuidSchema = z.string().uuid();
const instantSchema = isoInstantSchema;
/** bigint versions travel as decimal strings (never a JavaScript unsafe integer). */
const versionSchema = z.string().regex(/^(0|[1-9]\d{0,17})$/);
/** Exact USD amount with eight decimals. */
const moneySchema = z.string().regex(/^\d+\.\d{8}$/);

/** Spec 16.1 `AccountLifecycleView`: the authoritative lifecycle projection for the two timers. */
export const accountLifecycleViewSchema = z
  .object({
    accountId: uuidSchema,
    lifecycleId: uuidSchema,
    version: versionSchema,
    serverNow: instantSchema,
    activatedAt: instantSchema.nullable(),
    state: accountLifecycleStateSchema,
    subscription: z
      .object({
        id: uuidSchema.nullable(),
        paidThrough: instantSchema.nullable(),
        unpaidTerminationAt: instantSchema.nullable(),
        coverage: z.enum(ACCOUNT_SUBSCRIPTION_COVERAGES),
        weeklyPrice: moneySchema.nullable(),
        currency: z.literal("USD"),
        purchasableWeeks: z.array(z.number().int().positive()),
        canRenew: z.boolean(),
        blockedReasons: z.array(accountLifecycleErrorCodeSchema),
      })
      .strict(),
    inactivity: z
      .object({
        lastQualifyingActivityAt: instantSchema.nullable(),
        lastQualifyingActivityKind: z.enum(ACCOUNT_ACTIVITY_EVENT_KINDS).nullable(),
        deadlineAt: instantSchema.nullable(),
        durationSeconds: z.literal(ACCOUNT_INACTIVITY_DURATION_SECONDS),
      })
      .strict(),
    holds: z.array(
      z
        .object({
          reason: accountLifecycleHoldReasonSchema,
          since: instantSchema,
          sourceId: z.string().min(1).max(300),
        })
        .strict(),
    ),
    liquidation: z
      .object({
        required: z.boolean(),
        state: accountLiquidationIntentStateSchema.nullable(),
        reason: accountLiquidationCauseSchema.nullable(),
      })
      .strict(),
    permissions: z.object({ canOpenExposure: z.boolean(), canRequestPayout: z.boolean() }).strict(),
    terminal: z
      .object({
        effectiveAt: instantSchema,
        /** First element of `reasons` in canonical order. */
        reason: accountLifecycleTerminalReasonSchema,
        reasons: z.array(accountLifecycleTerminalReasonSchema).min(1).max(3),
      })
      .strict()
      .nullable(),
  })
  .strict()
  .superRefine((view, ctx) => {
    if ((view.state === "PERMANENTLY_CLOSED") !== (view.terminal !== null)) {
      ctx.addIssue({
        code: "custom",
        message: "terminal is set exactly when the lifecycle is PERMANENTLY_CLOSED",
        path: ["terminal"],
      });
    }
    if ((view.state === "PENDING_ACTIVATION") !== (view.activatedAt === null)) {
      ctx.addIssue({
        code: "custom",
        message: "activatedAt is null exactly when the lifecycle is PENDING_ACTIVATION",
        path: ["activatedAt"],
      });
    }
    if (view.activatedAt === null && view.inactivity.deadlineAt !== null) {
      ctx.addIssue({
        code: "custom",
        message: "the inactivity deadline exists only after activation",
        path: ["inactivity", "deadlineAt"],
      });
    }
    if (
      view.activatedAt !== null &&
      view.inactivity.deadlineAt !== null &&
      Date.parse(view.inactivity.deadlineAt) < Date.parse(view.activatedAt)
    ) {
      ctx.addIssue({
        code: "custom",
        message: "the inactivity deadline cannot precede activation",
        path: ["inactivity", "deadlineAt"],
      });
    }
    if (view.terminal !== null && !view.terminal.reasons.includes(view.terminal.reason)) {
      ctx.addIssue({
        code: "custom",
        message: "terminal.reason must be one of terminal.reasons",
        path: ["terminal", "reason"],
      });
    }
  });
export type AccountLifecycleView = z.infer<typeof accountLifecycleViewSchema>;

/** The four applicability branches of a lifecycle read (design 4). */
export const ACCOUNT_LIFECYCLE_MODELS = [
  "ROLLING",
  "LEGACY",
  "NOT_APPLICABLE",
  "UNAVAILABLE",
] as const;
export type AccountLifecycleModel = (typeof ACCOUNT_LIFECYCLE_MODELS)[number];

/**
 * Mapping and ownership determine applicability; absent evidence never becomes legacy.
 * `UNAVAILABLE` is a server decision (quarantine, incomplete mapping, missing evidence), not a
 * transport error, so the rest of a dashboard keeps rendering.
 * Maps to: GET /trading/accounts/:accountId/lifecycle, GET /admin/accounts/:id/lifecycle.
 */
export const accountLifecycleResultSchema = z.discriminatedUnion("model", [
  z.object({ model: z.literal("ROLLING"), lifecycle: accountLifecycleViewSchema }).strict(),
  z.object({ model: z.literal("LEGACY"), lifecycle: z.null() }).strict(),
  z.object({ model: z.literal("NOT_APPLICABLE"), lifecycle: z.null() }).strict(),
  z.object({ model: z.literal("UNAVAILABLE"), lifecycle: z.null() }).strict(),
]);
export type AccountLifecycleResult = z.infer<typeof accountLifecycleResultSchema>;
/** Alias with the design's name (`LifecycleResult`). */
export const lifecycleResultSchema = accountLifecycleResultSchema;
export type LifecycleResult = AccountLifecycleResult;

/** Maps to: GET /trading/account-lifecycles?accountId=... (one snapshot, at most 100 accounts). */
export const accountLifecycleBatchSchema = z
  .object({
    asOf: instantSchema,
    accounts: z
      .array(
        z
          .object({
            publicAccountId: z.string().min(1).max(64),
            result: accountLifecycleResultSchema,
          })
          .strict(),
      )
      .max(100),
  })
  .strict();
export type AccountLifecycleBatch = z.infer<typeof accountLifecycleBatchSchema>;
export const lifecycleBatchResponseSchema = accountLifecycleBatchSchema;
export type LifecycleBatchResponse = AccountLifecycleBatch;

/** Maps to: GET /admin/accounts/:id/lifecycle (ACCOUNT_OPERATIONS_READ); same projection as the trader. */
export const adminAccountLifecycleReadSchema = accountLifecycleResultSchema;
export type AdminAccountLifecycleRead = AccountLifecycleResult;

/**
 * Support vocabulary: what a support agent may do next. These are explanations and hand-offs only;
 * no value grants an account mutation (approve, release, Proceed, price, discount, reopen).
 */
export const SUPPORT_LIFECYCLE_ASSISTANCE = [
  "NONE",
  "EXPLAIN_RENEWAL",
  "EXPLAIN_LIQUIDATION",
  "EXPLAIN_TERMINATION",
  "EXPLAIN_HOLD",
  "ESCALATE_TO_ADMIN",
] as const;
export type SupportLifecycleAssistance = (typeof SUPPORT_LIFECYCLE_ASSISTANCE)[number];

/**
 * Support-safe lifecycle: reason, coverage and deadlines, liquidation state and the next permitted
 * assistance. No mutation permission, no hold `sourceId`, no payout, KYC, quote, wallet or
 * provider evidence, and no internal lifecycle or subscription identifiers.
 */
export const supportSafeLifecycleSchema = z
  .object({
    state: accountLifecycleStateSchema,
    coverage: z.enum(ACCOUNT_SUBSCRIPTION_COVERAGES),
    paidThrough: instantSchema.nullable(),
    unpaidTerminationAt: instantSchema.nullable(),
    inactivityDeadlineAt: instantSchema.nullable(),
    lastQualifyingActivityAt: instantSchema.nullable(),
    holdReasons: z.array(accountLifecycleHoldReasonSchema).max(8),
    liquidation: z
      .object({
        required: z.boolean(),
        state: accountLiquidationIntentStateSchema.nullable(),
        reason: accountLiquidationCauseSchema.nullable(),
      })
      .strict(),
    terminal: z
      .object({
        effectiveAt: instantSchema,
        reasons: z.array(accountLifecycleTerminalReasonSchema).min(1).max(3),
      })
      .strict()
      .nullable(),
    nextAssistance: z.enum(SUPPORT_LIFECYCLE_ASSISTANCE),
  })
  .strict();
export type SupportSafeLifecycle = z.infer<typeof supportSafeLifecycleSchema>;

export const supportSafeLifecycleResultSchema = z.discriminatedUnion("model", [
  z.object({ model: z.literal("ROLLING"), lifecycle: supportSafeLifecycleSchema }).strict(),
  z.object({ model: z.literal("LEGACY"), lifecycle: z.null() }).strict(),
  z.object({ model: z.literal("NOT_APPLICABLE"), lifecycle: z.null() }).strict(),
  z.object({ model: z.literal("UNAVAILABLE"), lifecycle: z.null() }).strict(),
]);
export type SupportSafeLifecycleResult = z.infer<typeof supportSafeLifecycleResultSchema>;

/**
 * One page of a ticket customer's accounts (support context). Pagination is forward by opaque
 * cursor; absent `customer lookup` permission means the whole context is null upstream, never an
 * empty page of this shape.
 * Maps to: support-agent ticket context (apps/api support-workspace.service.ts).
 */
export const supportSafeLifecycleListSchema = z
  .object({
    asOf: instantSchema,
    items: z
      .array(
        z
          .object({
            publicAccountId: z.string().min(1).max(64),
            accountLabel: z.string().min(1).max(120),
            result: supportSafeLifecycleResultSchema,
          })
          .strict(),
      )
      .max(100),
    nextCursor: z.string().min(1).max(512).nullable(),
  })
  .strict();
export type SupportSafeLifecycleList = z.infer<typeof supportSafeLifecycleListSchema>;

/** Envelope carried in `outbox_messages.payload` for every lifecycle event (Q12, spec 8.1, 20).
 * Event-specific fields are added by the owning phase with `.extend(...)`. */
export const accountLifecycleEventEnvelopeSchema = z
  .object({
    eventType: accountLifecycleEventNameSchema,
    schemaVersion: z.literal(ACCOUNT_LIFECYCLE_SCHEMA_VERSION),
    operationId: uuidSchema,
    aggregateId: uuidSchema,
    aggregateVersion: versionSchema,
    correlationId: z.string().min(1).max(200),
    occurredAt: instantSchema,
  })
  .strict();
export type AccountLifecycleEventEnvelope = z.infer<typeof accountLifecycleEventEnvelopeSchema>;

/** The stored form of `account_lifecycles.terminal_reasons`: distinct and sorted in byte order. */
export function canonicalizeAccountLifecycleTerminalReasons(
  reasons: readonly AccountLifecycleTerminalReason[],
): AccountLifecycleTerminalReason[] {
  return [...new Set(reasons)].sort();
}
