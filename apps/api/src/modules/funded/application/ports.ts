import type { JsonObject } from "@propfirm/contracts/api";
import type {
  FundedMode,
  ScalingReviewDecision,
  ScalingReviewTransition,
} from "../domain/index.js";

export interface FundedIdGenerator {
  generate(): string;
}

export interface FundedAccountResult {
  readonly fundedAccountId: string;
  readonly userId: string;
  readonly sourceChallengeId: string;
  readonly publicAccountId: string;
  readonly publicNumber: bigint;
  readonly mode: FundedMode | null;
  readonly originalFundedSize: string;
  readonly currentFundedSize: string;
  readonly status: string;
  readonly activatedAt: Date | null;
  readonly failedAt: Date | null;
  readonly version: bigint;
}

export interface CreateFundedAccountPersistenceInput {
  readonly sourceChallengeId: string;
  readonly fundedAccountId: string;
  readonly outboxMessageId: string;
  readonly createdAt: Date;
}

export interface SelectFundedModePersistenceInput {
  readonly fundedAccountId: string;
  readonly selectedByUserId: string;
  readonly mode: FundedMode;
  readonly outboxMessageId: string;
  readonly selectedAt: Date;
}

export interface FundedActivationFacts {
  readonly mode: FundedMode;
  readonly currentFundedSize: string;
  readonly publicAccountId: string;
}

export interface FundedActivationPlan {
  readonly tradingAccountId: string;
  readonly instanceId: string;
  readonly scalingGenerationId: string;
  readonly scalingCycleId: string;
  readonly outboxMessageId: string;
  readonly ruleSnapshot: JsonObject;
  readonly ruleSnapshotVersion: 1;
}

export interface ActivateFundedAccountPersistenceInput {
  readonly fundedAccountId: string;
  readonly userId: string;
  readonly activatedAt: Date;
  readonly plan: (facts: FundedActivationFacts) => FundedActivationPlan;
}

export interface FundedActivationResult extends FundedAccountResult {
  readonly tradingAccountId: string;
  readonly instanceId: string;
  readonly instanceNumber: 1;
  readonly ruleSnapshot: JsonObject;
  readonly ruleSnapshotVersion: 1;
}

export interface ScalingReviewPersistenceFacts {
  readonly accountStatus: string;
  readonly currentLevel: number;
  readonly currentSize: string;
  readonly currentBaseline: string;
  readonly generationNumber: number;
  readonly paidQualifyingPayoutCount: number;
}

export interface ScalingReviewPlan {
  readonly reviewId: string;
  readonly nextGenerationId: string;
  readonly nextCycleId: string;
  readonly outboxMessageId: string;
  readonly transition: ScalingReviewTransition;
}

export interface SubmitScalingReviewPersistenceInput {
  readonly fundedAccountId: string;
  readonly expectedGenerationId: string;
  readonly adminId: string;
  readonly decision: ScalingReviewDecision;
  readonly reason: string;
  readonly riskSnapshot: JsonObject;
  readonly decidedAt: Date;
  readonly plan: (facts: ScalingReviewPersistenceFacts) => ScalingReviewPlan;
}

export interface ScalingReviewResult {
  readonly reviewId: string;
  readonly fundedAccountId: string;
  readonly generationId: string;
  readonly decision: ScalingReviewDecision;
  readonly fromLevel: number;
  readonly toLevel: number;
  readonly fromSize: string;
  readonly toSize: string;
  readonly status: "ACTIVE" | "HELD" | "FAILED";
  readonly generationNumber: number;
}

/** Opaque capability for composing activation inside an existing owning transaction. */
export interface FundedActivationTransaction {
  readonly kind: "FUNDED_ACTIVATION_TRANSACTION";
}

export interface FundedPersistencePort {
  createFundedAccount(input: CreateFundedAccountPersistenceInput): Promise<FundedAccountResult>;
  selectMode(input: SelectFundedModePersistenceInput): Promise<FundedAccountResult>;
  activateFundedAccount(
    input: ActivateFundedAccountPersistenceInput,
  ): Promise<FundedActivationResult>;
  submitScalingReview(input: SubmitScalingReviewPersistenceInput): Promise<ScalingReviewResult>;
}

export interface TransactionBoundFundedActivationPersistencePort {
  activateFundedAccountInTransaction(
    transaction: FundedActivationTransaction,
    input: ActivateFundedAccountPersistenceInput,
  ): Promise<FundedActivationResult>;
}

/** Future paid-reset composition boundary. Day 18 deliberately provides no implementation. */
export interface PaidFundedResetApplicationPort {
  applyPaidReset(input: {
    readonly fundedResetId: string;
    readonly authoritativePaymentId: string;
    readonly paidAt: Date;
  }): Promise<unknown>;
}
