import type { Brand } from "@propfirm/shared/ids";

export type UserId = Brand<string, "UserId">;
export type TradingAccountId = Brand<string, "TradingAccountId">;
export type ChallengeId = Brand<string, "ChallengeId">;
export type ChallengeOrderId = Brand<string, "ChallengeOrderId">;
export type ChallengeProductId = Brand<string, "ChallengeProductId">;
export type ChallengePhaseId = Brand<string, "ChallengePhaseId">;
export type ChallengePhaseAttemptId = Brand<string, "ChallengePhaseAttemptId">;
export type ChallengeReviewId = Brand<string, "ChallengeReviewId">;
export type PayoutId = Brand<string, "PayoutId">;
export type RequestId = Brand<string, "RequestId">;
export type CorrelationId = Brand<string, "CorrelationId">;
export type AccountLifecycleId = Brand<string, "AccountLifecycleId">;
export type AccountLifecycleHoldId = Brand<string, "AccountLifecycleHoldId">;
export type AccountLiquidationIntentId = Brand<string, "AccountLiquidationIntentId">;
export type EvaluationQualificationId = Brand<string, "EvaluationQualificationId">;
