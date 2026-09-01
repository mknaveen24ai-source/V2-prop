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

export interface ChallengeCheckoutChildResult {
  readonly orderId: ChallengeOrderId;
  readonly publicOrderId: string;
  readonly challenge?: ChallengeCreationResultSnapshot;
}

export interface ChallengeOrderCreationResult {
  readonly checkoutId: string;
  readonly publicCheckoutId: string;
  readonly status: "AWAITING_PAYMENT" | "COMPLETED";
  readonly quantity: number;
  readonly unitBaseAmount: string;
  readonly unitDiscountAmount: string;
  readonly unitFinalAmount: string;
  readonly totalBaseAmount: string;
  readonly totalDiscountAmount: string;
  readonly totalFinalAmount: string;
  readonly currency: "USD";
  readonly promotionType: "NONE" | "COUPON" | "AFFILIATE";
  readonly orders: readonly ChallengeCheckoutChildResult[];
  /** @deprecated Use orders[0].orderId. */
  readonly orderId: ChallengeOrderId;
  /** @deprecated Use orders[0].publicOrderId. */
  readonly publicOrderId: string;
  /** @deprecated Use unitBaseAmount. */
  readonly baseAmount: string;
  /** @deprecated Use unitDiscountAmount. */
  readonly discountAmount: string;
  /** @deprecated Use totalFinalAmount. */
  readonly finalAmount: string;
  /** @deprecated Use orders[0].challenge. */
  readonly challenge?: ChallengeCreationResultSnapshot;
}

export interface CreateChallengeOrderPersistenceInput {
  readonly checkoutId: string;
  readonly publicCheckoutId: string;
  readonly quantity: number;
  readonly children: readonly {
    readonly orderId: ChallengeOrderId;
    readonly publicOrderId: string;
    readonly redemptionId: string;
    readonly attributionId: string;
    readonly orderOutboxMessageId: string;
    readonly promotionOutboxMessageId: string;
  }[];
  readonly checkoutOutboxMessageId: string;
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
  readonly checkoutId: string;
  readonly status: "COMPLETED";
  readonly orders: readonly ChallengeCheckoutChildResult[];
  /** @deprecated Use orders[0].challenge. */
  readonly challenge: ChallengeCreationResultSnapshot;
}

export interface FulfillPaidOrderPersistenceInput {
  readonly checkoutId: string;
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

export interface CommerceProductRecord {
  readonly id: string;
  readonly productVersion: number;
  readonly challengeType: "ONE_STEP" | "TWO_STEP" | "THREE_STEP";
  readonly accountSize: string;
  readonly basePrice: string;
  readonly currency: "USD";
  readonly status: "ACTIVE";
}

export interface CommerceOrderRecord {
  readonly id: string;
  readonly publicOrderId: string;
  readonly checkoutId: string;
  readonly publicCheckoutId: string;
  readonly challengeProductId: string;
  readonly status: string;
  readonly baseAmount: string;
  readonly discountAmount: string;
  readonly finalAmount: string;
  readonly currency: "USD";
  readonly quantity: number;
  readonly createdAt: string;
  readonly completedAt: string | null;
}

export interface CommerceReadPort {
  listProducts(): Promise<readonly CommerceProductRecord[]>;
  getProduct(productId: string): Promise<CommerceProductRecord>;
  validateCoupon(input: {
    readonly userId: string;
    readonly productId: string;
    readonly couponCode: string;
    readonly evaluatedAt: Date;
  }): Promise<Readonly<Record<string, unknown>>>;
  validateAffiliate(input: {
    readonly productId: string;
    readonly affiliateCode: string;
  }): Promise<Readonly<Record<string, unknown>>>;
  listOrders(input: {
    readonly userId: string;
    readonly status?: string;
    readonly from?: Date;
    readonly to?: Date;
  }): Promise<readonly CommerceOrderRecord[]>;
  getOrder(userId: string, orderId: string): Promise<CommerceOrderRecord>;
}
