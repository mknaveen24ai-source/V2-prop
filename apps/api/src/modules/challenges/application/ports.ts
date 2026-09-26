import type {
  ChallengeId,
  ChallengeOrderId,
  ChallengePhaseAttemptId,
  ChallengePhaseId,
  ChallengeReviewId,
  TradingAccountId,
  UserId,
} from "@propfirm/contracts/ids";
import type { JsonObject } from "@propfirm/contracts/api";
import type { ChallengeType, ReviewDecision } from "../domain/index.js";

export interface IdGenerator {
  generate(): string;
}

export interface BrokerTradingDayPort {
  forInstant(instant: Date): Promise<string>;
}

export interface CreateChallengeResetOrderPersistenceInput {
  readonly resetOrderId: string;
  readonly userId: string;
  readonly phaseId: string;
  readonly idempotencyOperationKey: string;
  readonly createdAt: Date;
}

export interface CreateChallengeResetOrderResult {
  readonly id: string;
  readonly failedAttemptId: string;
  readonly newAttemptId: string | null;
  readonly resetPnl: string;
  readonly resetPrice: string;
  readonly priceCurrency: "USD";
  readonly status: string;
  readonly createdAt: string;
  readonly appliedAt: string | null;
  readonly replayed: boolean;
}

export interface ChallengeResetOrderPersistencePort {
  createResetOrder(
    input: CreateChallengeResetOrderPersistenceInput,
  ): Promise<CreateChallengeResetOrderResult>;
}

/** Opaque transaction capability. Only a transaction-bound bootstrap adapter may consume it. */
export interface ChallengeActivationTransaction {
  readonly kind: "CHALLENGE_ACTIVATION_TRANSACTION";
}

/** Opaque capability for composing Challenge creation inside an owning database transaction. */
export interface ChallengeCreationTransaction {
  readonly kind: "CHALLENGE_CREATION_TRANSACTION";
}

export interface ChallengeRiskBootstrapInput {
  readonly tradingAccountId: TradingAccountId;
  readonly attemptId: ChallengePhaseAttemptId;
  readonly accountSize: string;
  readonly ruleSnapshot: JsonObject;
  readonly ruleSnapshotVersion: number;
  readonly brokerTradingDay: string;
  readonly activatedAt: Date;
}

export interface ChallengeRiskBootstrapPort {
  /** Must persist the complete Day-1 activation state through the supplied transaction capability. */
  bootstrap(
    transaction: ChallengeActivationTransaction,
    input: ChallengeRiskBootstrapInput,
  ): Promise<void>;
}

export interface ChallengeLifecycleResult {
  readonly challengeId: ChallengeId;
  readonly phaseId: ChallengePhaseId;
  readonly attemptId: ChallengePhaseAttemptId;
  readonly tradingAccountId: TradingAccountId;
  readonly challengeStatus: string;
  readonly phaseStatus: string;
  readonly attemptStatus: string;
  readonly tradingAccountStatus: string;
  readonly challengeType: ChallengeType;
  readonly accountSize: string;
  readonly ruleSnapshot: JsonObject;
  readonly ruleSnapshotVersion: number;
  readonly phaseNumber: number;
  readonly attemptNumber: number;
  readonly basePublicNumber: bigint;
  readonly publicAccountId: string;
  readonly startedAt: Date | null;
  readonly deadlineAt: Date | null;
}

export interface CreateChallengePersistenceInput {
  readonly challengeId: ChallengeId;
  readonly orderId: ChallengeOrderId;
  readonly orderItemId?: string;
  readonly userId: UserId;
  readonly challengeType: ChallengeType;
  readonly accountSize: string;
  readonly productVersion: number;
  readonly ruleSnapshot: JsonObject;
  readonly ruleSnapshotVersion: number;
  readonly challengeModelId?: string;
  readonly modelRuleVersionId?: string;
  readonly phaseId: ChallengePhaseId;
  readonly attemptId: ChallengePhaseAttemptId;
  readonly tradingAccountId: TradingAccountId;
  readonly createdAt: Date;
  readonly deadlineAt: Date | null;
  readonly profitTargetPct: string;
  readonly displayNumberNamespace: string;
  readonly publicIdForBaseNumber: (basePublicNumber: bigint) => string;
  readonly bootstrap: (
    transaction: ChallengeActivationTransaction,
    result: ChallengeLifecycleResult,
  ) => Promise<void>;
}

export interface RequestPhaseReviewPersistenceInput {
  readonly attemptId: ChallengePhaseAttemptId;
  readonly eligibilitySnapshot: JsonObject;
  readonly requestedAt: Date;
}

export interface RequestCompletionReviewPersistenceInput {
  readonly attemptId: ChallengePhaseAttemptId;
  readonly evaluatedAt: Date;
  /** Internal authoritative boundary fact; never populated from a frontend request. */
  readonly simultaneousNewTerminalBreachAt?: Date;
}

export type CompletionReviewRequestResult =
  | {
      readonly type: "REQUESTED" | "REPLAYED";
      readonly lifecycle: ChallengeLifecycleResult;
      readonly eligibilitySnapshot: JsonObject;
    }
  | {
      readonly type: "NOT_ELIGIBLE";
      readonly reasons: readonly string[];
    }
  | { readonly type: "UNRESOLVED_DEADLINE_TIE" | "UNRESOLVED_TERMINAL_BREACH_TIE" };

export interface NextPhaseActivationPlan {
  readonly phaseId: ChallengePhaseId;
  readonly attemptId: ChallengePhaseAttemptId;
  readonly tradingAccountId: TradingAccountId;
  readonly phaseNumber: number;
  readonly profitTargetPct: string;
  readonly publicAccountId: string;
  readonly startedAt: Date | null;
  readonly deadlineAt: Date | null;
  readonly bootstrap: (
    transaction: ChallengeActivationTransaction,
    result: ChallengeLifecycleResult,
  ) => Promise<void>;
}

export interface SubmitReviewPersistenceInput {
  readonly attemptId: ChallengePhaseAttemptId;
  readonly reviewId: ChallengeReviewId;
  readonly adminId: string;
  readonly decision: ReviewDecision;
  readonly reason: string;
  readonly notes?: string;
  readonly idempotencyKey: string;
  readonly requestFingerprint: string;
  readonly reviewedAt: Date;
  readonly nextPhasePlan: (current: ChallengeLifecycleResult) => NextPhaseActivationPlan;
}

export interface ChallengeReviewResult {
  readonly reviewId: ChallengeReviewId;
  readonly lifecycle: ChallengeLifecycleResult;
  readonly decision: ReviewDecision;
  readonly replayed: boolean;
}

export interface ExpireAttemptPersistenceInput {
  readonly attemptId: ChallengePhaseAttemptId;
  readonly expiredAt: Date;
}

export interface ResetActivationPlan {
  readonly attemptId: ChallengePhaseAttemptId;
  readonly tradingAccountId: TradingAccountId;
  readonly publicAccountId: string;
  readonly startedAt: Date | null;
  readonly deadlineAt: Date | null;
  readonly authorizationId: string;
  readonly bootstrap: (
    transaction: ChallengeActivationTransaction,
    result: ChallengeLifecycleResult,
  ) => Promise<void>;
}

export interface ApplyResetPersistenceInput {
  readonly failedAttemptId: ChallengePhaseAttemptId;
  readonly authorizationId: string;
  readonly requestFingerprint: string;
  readonly appliedAt: Date;
  readonly resetPlan: (failed: ChallengeLifecycleResult) => ResetActivationPlan;
}

/** Narrow, semantic persistence operations. Each method is one database transaction. */
export interface ChallengeLifecyclePersistencePort {
  createChallenge(input: CreateChallengePersistenceInput): Promise<ChallengeLifecycleResult>;
  requestPhaseReview(input: RequestPhaseReviewPersistenceInput): Promise<ChallengeLifecycleResult>;
  submitReview(input: SubmitReviewPersistenceInput): Promise<ChallengeReviewResult>;
  expireAttempt(input: ExpireAttemptPersistenceInput): Promise<ChallengeLifecycleResult>;
  applyAuthorizedReset(input: ApplyResetPersistenceInput): Promise<ChallengeLifecycleResult>;
}

export interface TransactionBoundChallengeCreationPersistencePort {
  createChallengeInTransaction(
    transaction: ChallengeCreationTransaction,
    input: CreateChallengePersistenceInput,
  ): Promise<ChallengeLifecycleResult>;
}

export interface ChallengeCompletionReviewPersistencePort {
  requestCompletionReview(
    input: RequestCompletionReviewPersistenceInput,
  ): Promise<CompletionReviewRequestResult>;
}
