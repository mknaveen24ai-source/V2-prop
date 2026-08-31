import type { JsonObject } from "@propfirm/contracts/api";
import type { ChallengeOrderId, ChallengeProductId, UserId } from "@propfirm/contracts/ids";
import type {
  AuthorizedChallengeCreationSpec,
  ChallengeCreationTransaction,
} from "../../challenges/application/index.js";

export interface CommerceIdGenerator {
  generate(): string;
}

export interface ChallengeRuleSnapshotResult {
  readonly ruleSnapshot: JsonObject;
  readonly ruleSnapshotVersion: number;
}

export interface ChallengeRuleSnapshotProvider {
  current(): Promise<ChallengeRuleSnapshotResult>;
}

export interface ChallengeCreationResultSnapshot {
  readonly challengeId: string;
  readonly challengeStatus: string;
  readonly phaseId: string;
  readonly attemptId: string;
  readonly tradingAccountId: string;
  readonly publicAccountId: string;
}

export interface ChallengeOrderCreationResult {
  readonly orderId: ChallengeOrderId;
  readonly publicOrderId: string;
  readonly status: "CREATED" | "COMPLETED";
  readonly baseAmount: string;
  readonly discountAmount: string;
  readonly finalAmount: string;
  readonly currency: "USD";
  readonly promotionType: "NONE" | "COUPON" | "AFFILIATE";
  readonly challenge?: ChallengeCreationResultSnapshot;
}

export interface CreateChallengeOrderPersistenceInput {
  readonly orderId: ChallengeOrderId;
  readonly publicOrderId: string;
  readonly redemptionId: string;
  readonly attributionId: string;
  readonly outboxMessageIds: readonly [string, string, string];
  readonly userId: UserId;
  readonly challengeProductId: ChallengeProductId;
  readonly idempotencyOperationKey: string;
  readonly requestFingerprint: string;
  readonly couponCodeNormalized: string | null;
  readonly couponCodeUsed: string | null;
  readonly affiliateCodeNormalized: string | null;
  readonly affiliateCodeUsed: string | null;
  readonly ruleSnapshot: JsonObject;
  readonly ruleSnapshotVersion: number;
  readonly createdAt: Date;
  readonly createChallenge: (
    transaction: ChallengeCreationTransaction,
    spec: AuthorizedChallengeCreationSpec,
  ) => Promise<ChallengeCreationResultSnapshot>;
}

export interface CommerceOrderPersistencePort {
  createChallengeOrder(
    input: CreateChallengeOrderPersistenceInput,
  ): Promise<ChallengeOrderCreationResult>;
}

export interface PaidOrderFulfillmentResult {
  readonly orderId: ChallengeOrderId;
  readonly status: "COMPLETED";
  readonly challenge: ChallengeCreationResultSnapshot;
}

export interface FulfillPaidOrderPersistenceInput {
  readonly orderId: ChallengeOrderId;
  readonly paymentId: string;
  readonly fulfilledAt: Date;
  readonly createChallenge: (
    transaction: ChallengeCreationTransaction,
    spec: AuthorizedChallengeCreationSpec,
  ) => Promise<ChallengeCreationResultSnapshot>;
}

export interface PaidOrderFulfillmentPersistencePort {
  fulfillPaidOrder(input: FulfillPaidOrderPersistenceInput): Promise<PaidOrderFulfillmentResult>;
}
