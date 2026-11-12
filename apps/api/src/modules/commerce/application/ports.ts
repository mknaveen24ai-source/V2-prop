import type { JsonObject } from "@propfirm/contracts/api";
import type { ChallengeOrderId, ChallengeProductId, UserId } from "@propfirm/contracts/ids";
import type {
  AuthorizedChallengeCreationSpec,
  ChallengeCreationTransaction,
} from "../../challenges/application/index.js";
import type { PaymentSettlementTransaction } from "./payment-settlement-transaction.js";

export interface CommerceIdGenerator {
  generate(): string;
}

export interface ChallengeRuleSnapshotResult {
  readonly ruleSnapshot: JsonObject;
  readonly ruleSnapshotVersion: number;
}

export interface ChallengeRuleSnapshotProvider {
  /**
   * The product's active rule snapshot. A caller that already holds an open transaction passes it,
   * and the read then runs on that transaction instead of taking a second pool connection (P0-9:
   * waiting for a connection while holding row locks froze the pool). Without one, the provider
   * reads through the pool.
   */
  current(
    challengeProductId: string,
    transaction?: ChallengeCreationTransaction,
  ): Promise<ChallengeRuleSnapshotResult>;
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
  readonly items?: readonly ChallengeOrderItemResult[];
}

export interface ChallengeOrderItemResult {
  readonly orderItemId: string;
  readonly itemIndex: number;
  readonly challengeProductId: string;
  readonly status: "PENDING" | "FULFILLED";
  readonly unitFinalAmount: string;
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
  createChallengeOrderInTransaction?(
    transaction: ChallengeCreationTransaction,
    input: CreateChallengeOrderPersistenceInput,
  ): Promise<ChallengeOrderCreationResult>;
  fulfillPromotionOrderInTransaction?(
    transaction: ChallengeCreationTransaction,
    grantId: string,
    createChallenge: CreateChallengeOrderPersistenceInput["createChallenge"],
  ): Promise<ChallengeCreationResultSnapshot>;

  createChallengeOrder(
    input: CreateChallengeOrderPersistenceInput,
  ): Promise<ChallengeOrderCreationResult>;
  createBundleOrder(
    input: CreateBundleOrderPersistenceInput,
  ): Promise<ChallengeOrderCreationResult>;
}

export interface CreateBundleOrderPersistenceInput {
  readonly checkoutId: string;
  readonly publicCheckoutId: string;
  readonly orderId: ChallengeOrderId;
  readonly publicOrderId: string;
  readonly checkoutOutboxMessageId: string;
  readonly orderOutboxMessageId: string;
  readonly userId: UserId;
  readonly idempotencyOperationKey: string;
  readonly inventoryIdempotencyKey: string;
  readonly requestFingerprint: string;
  readonly createdAt: Date;
  readonly lines: readonly {
    readonly checkoutItemId: string;
    readonly challengeProductId: ChallengeProductId;
    readonly quantity: number;
    readonly ruleSnapshot: JsonObject;
    readonly ruleSnapshotVersion: number;
    readonly orderItems: readonly { readonly orderItemId: string }[];
  }[];
  readonly createChallenge: (
    transaction: ChallengeCreationTransaction,
    spec: AuthorizedChallengeCreationSpec,
  ) => Promise<ChallengeCreationResultSnapshot>;
}

export type PaidOrderFulfillmentResult =
  | {
      readonly checkoutId: string;
      readonly status: "COMPLETED";
      readonly orders: readonly ChallengeCheckoutChildResult[];
      /** @deprecated Use orders[0].challenge. */
      readonly challenge: ChallengeCreationResultSnapshot;
    }
  | {
      readonly checkoutId: string;
      readonly status: "MANUAL_REVIEW";
      readonly orders: readonly ChallengeCheckoutChildResult[];
      readonly challenge?: never;
    };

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
  fulfillPaidOrderInTransaction(
    transaction: PaymentSettlementTransaction,
    input: FulfillPaidOrderPersistenceInput,
  ): Promise<PaidOrderFulfillmentResult>;
}

export interface CommerceProductRecord {
  readonly id: string;
  readonly productVersion: number;
  readonly challengeType: "ONE_STEP";
  readonly accountSize: string;
  readonly basePrice: string;
  readonly currency: "USD";
  readonly status: "ACTIVE";
  readonly challengeModelId: string;
  readonly modelId: string;
  readonly modelNumber: number;
  readonly modelName: string;
  readonly modelRuleVersionId: string;
  readonly inventory: {
    readonly mode: "LIMITED" | "UNLIMITED" | "UNAVAILABLE" | "CONFIGURATION_ERROR";
    readonly availableQuantity: number | null;
    readonly lowStock: boolean;
    readonly soldOut: boolean;
    readonly reservationDurationMinutes: number | null;
  };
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
  readonly checkoutKind?: "SINGLE" | "BUNDLE";
  readonly reservationExpiresAt?: string | null;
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
