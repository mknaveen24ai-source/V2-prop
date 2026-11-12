import { createHash } from "node:crypto";
import type { ChallengeOrderId, ChallengeProductId, UserId } from "@propfirm/contracts/ids";
import type { Clock } from "@propfirm/shared/time";
import type {
  ChallengeCreationTransaction,
  CreateChallengeUseCase,
} from "../../challenges/application/index.js";
import { commerceError, normalizePromotionCode } from "../domain/index.js";
import type {
  ChallengeCreationResultSnapshot,
  ChallengeOrderCreationResult,
  ChallengeRuleSnapshotProvider,
  CommerceIdGenerator,
  CommerceOrderPersistencePort,
} from "./ports.js";

export interface CreateChallengeOrderInput {
  readonly userId: UserId;
  readonly challengeProductId?: ChallengeProductId;
  readonly items?: readonly {
    readonly challengeProductId: ChallengeProductId;
    readonly quantity: number;
  }[];
  readonly idempotencyKey: string;
  readonly quantity?: number;
  readonly couponCode?: string;
  readonly affiliateCode?: string;
}

function fingerprint(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function challengeResult(
  result: Awaited<ReturnType<CreateChallengeUseCase["executeInTransaction"]>>,
): ChallengeCreationResultSnapshot {
  return Object.freeze({
    challengeId: result.challengeId,
    challengeStatus: result.challengeStatus,
    phaseId: result.phaseId,
    attemptId: result.attemptId,
    tradingAccountId: result.tradingAccountId,
    publicAccountId: result.publicAccountId,
  });
}

export class CreateChallengeOrderUseCase {
  constructor(
    private readonly persistence: CommerceOrderPersistencePort,
    private readonly challengeCreation: CreateChallengeUseCase,
    private readonly ruleSnapshots: ChallengeRuleSnapshotProvider,
    private readonly clock: Clock,
    private readonly ids: CommerceIdGenerator,
  ) {}

  async execute(
    input: CreateChallengeOrderInput,
    transaction?: ChallengeCreationTransaction,
  ): Promise<ChallengeOrderCreationResult> {
    if (input.items !== undefined) return this.executeBundle({ ...input, items: input.items });
    if (input.challengeProductId === undefined) {
      throw commerceError("CHALLENGE_PRODUCT_REQUIRED", "Challenge product is required");
    }
    const quantity = input.quantity ?? 1;
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10) {
      throw commerceError(
        "CHECKOUT_QUANTITY_INVALID",
        "Checkout quantity must be an integer from 1 to 10",
      );
    }
    const idempotencyKey = input.idempotencyKey.trim();
    if (idempotencyKey.length === 0) {
      throw commerceError("IDEMPOTENCY_KEY_REQUIRED", "Idempotency key is required");
    }
    if (input.couponCode !== undefined && input.affiliateCode !== undefined) {
      throw commerceError(
        "COUPON_AFFILIATE_MUTUALLY_EXCLUSIVE",
        "Coupon and Affiliate codes cannot be combined",
      );
    }
    const couponCodeNormalized =
      input.couponCode === undefined ? null : normalizePromotionCode(input.couponCode);
    const affiliateCodeNormalized =
      input.affiliateCode === undefined ? null : normalizePromotionCode(input.affiliateCode);
    const promotionType =
      couponCodeNormalized !== null
        ? "COUPON"
        : affiliateCodeNormalized !== null
          ? "AFFILIATE"
          : "NONE";
    const requestFingerprint = fingerprint({
      userId: input.userId,
      challengeProductId: input.challengeProductId,
      quantity: quantity.toString(),
      promotionType,
      couponCodeNormalized,
      affiliateCodeNormalized,
    });
    // P0-9: inside the caller's transaction (which may hold the buyer's row lock) the read must
    // not wait for a second pool connection.
    const rules = await this.ruleSnapshots.current(input.challengeProductId, transaction);
    const checkoutId = this.ids.generate();
    let publicCheckoutId = this.ids.generate();
    if (publicCheckoutId === checkoutId) publicCheckoutId = this.ids.generate();
    if (publicCheckoutId === checkoutId) {
      throw commerceError(
        "PUBLIC_CHECKOUT_ID_GENERATION_FAILED",
        "Public checkout identity must differ from the internal checkout identity",
      );
    }
    const children = Array.from({ length: quantity }, () => ({
      orderId: this.ids.generate() as ChallengeOrderId,
      publicOrderId: this.ids.generate(),
      redemptionId: this.ids.generate(),
      attributionId: this.ids.generate(),
      orderOutboxMessageId: this.ids.generate(),
      promotionOutboxMessageId: this.ids.generate(),
    }));
    const preparedChallengeContext = await this.challengeCreation.prepareCreationContext(
      this.clock.now(),
    );

    const create =
      transaction === undefined
        ? this.persistence.createChallengeOrder.bind(this.persistence)
        : (spec: Parameters<CommerceOrderPersistencePort["createChallengeOrder"]>[0]) => {
            if (!this.persistence.createChallengeOrderInTransaction)
              throw new Error("COUPON_TRANSACTION_UNAVAILABLE");
            return this.persistence.createChallengeOrderInTransaction(transaction, spec);
          };
    return create({
      checkoutId,
      publicCheckoutId,
      quantity,
      children,
      checkoutOutboxMessageId: this.ids.generate(),
      userId: input.userId,
      challengeProductId: input.challengeProductId,
      idempotencyOperationKey: `${input.userId}:${idempotencyKey}`,
      requestFingerprint,
      couponCodeNormalized,
      couponCodeUsed: input.couponCode?.trim() ?? null,
      affiliateCodeNormalized,
      affiliateCodeUsed: input.affiliateCode?.trim() ?? null,
      ruleSnapshot: rules.ruleSnapshot,
      ruleSnapshotVersion: rules.ruleSnapshotVersion,
      createdAt: preparedChallengeContext.startedAt,
      createChallenge: async (transaction, spec) =>
        challengeResult(
          await this.challengeCreation.executeInTransaction(
            transaction,
            spec,
            preparedChallengeContext,
          ),
        ),
    });
  }

  async fulfillPromotion(transaction: ChallengeCreationTransaction, grantId: string) {
    const prepared = await this.challengeCreation.prepareCreationContext(this.clock.now());
    if (!this.persistence.fulfillPromotionOrderInTransaction)
      throw new Error("COUPON_TRANSACTION_UNAVAILABLE");
    return this.persistence.fulfillPromotionOrderInTransaction(
      transaction,
      grantId,
      async (context, spec) =>
        challengeResult(await this.challengeCreation.executeInTransaction(context, spec, prepared)),
    );
  }

  private async executeBundle(
    input: CreateChallengeOrderInput & {
      readonly items: readonly {
        readonly challengeProductId: ChallengeProductId;
        readonly quantity: number;
      }[];
    },
  ): Promise<ChallengeOrderCreationResult> {
    if (input.challengeProductId !== undefined) {
      throw commerceError(
        "BUNDLE_REQUEST_INVALID",
        "Bundle checkout cannot include the legacy challengeProductId field",
      );
    }
    if (input.couponCode !== undefined || input.affiliateCode !== undefined) {
      throw commerceError(
        "BUNDLE_PROMOTION_UNSUPPORTED",
        "Bundle promotions require an explicitly configured bundle promotion policy",
      );
    }
    if (input.items.length === 0) {
      throw commerceError("BUNDLE_EMPTY", "Bundle checkout requires at least one item");
    }
    const combined = new Map<string, number>();
    for (const item of input.items) {
      if (!Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 10) {
        throw commerceError(
          "CHECKOUT_QUANTITY_INVALID",
          "Bundle item quantity must be an integer from 1 to 10",
        );
      }
      combined.set(
        item.challengeProductId,
        (combined.get(item.challengeProductId) ?? 0) + item.quantity,
      );
    }
    const items = [...combined.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([challengeProductId, quantity]) => ({
        challengeProductId: challengeProductId as ChallengeProductId,
        quantity,
      }));
    const quantity = items.reduce((total, item) => total + item.quantity, 0);
    if (quantity > 10) {
      throw commerceError("CHECKOUT_QUANTITY_INVALID", "Bundle checkout cannot exceed 10 accounts");
    }
    const idempotencyKey = input.idempotencyKey.trim();
    if (idempotencyKey.length === 0) {
      throw commerceError("IDEMPOTENCY_KEY_REQUIRED", "Idempotency key is required");
    }
    const requestFingerprint = fingerprint({
      userId: input.userId,
      items: items.map((item) => ({
        challengeProductId: item.challengeProductId,
        quantity: item.quantity,
      })),
      promotionType: "NONE",
    });
    const checkoutId = this.ids.generate();
    let publicCheckoutId = this.ids.generate();
    if (publicCheckoutId === checkoutId) publicCheckoutId = this.ids.generate();
    if (publicCheckoutId === checkoutId) {
      throw commerceError(
        "PUBLIC_CHECKOUT_ID_GENERATION_FAILED",
        "Public checkout identity must differ from the internal checkout identity",
      );
    }
    const orderId = this.ids.generate() as ChallengeOrderId;
    let publicOrderId = this.ids.generate();
    if (publicOrderId === orderId) publicOrderId = this.ids.generate();
    const preparedChallengeContext = await this.challengeCreation.prepareCreationContext(
      this.clock.now(),
    );
    const lines = await Promise.all(
      items.map(async (item) => {
        const rules = await this.ruleSnapshots.current(item.challengeProductId);
        return {
          challengeProductId: item.challengeProductId,
          quantity: item.quantity,
          checkoutItemId: this.ids.generate(),
          ruleSnapshot: rules.ruleSnapshot,
          ruleSnapshotVersion: rules.ruleSnapshotVersion,
          orderItems: Array.from({ length: item.quantity }, () => ({
            orderItemId: this.ids.generate(),
          })),
        };
      }),
    );
    return this.persistence.createBundleOrder({
      checkoutId,
      publicCheckoutId,
      orderId,
      publicOrderId,
      checkoutOutboxMessageId: this.ids.generate(),
      orderOutboxMessageId: this.ids.generate(),
      userId: input.userId,
      idempotencyOperationKey: `${input.userId}:${idempotencyKey}`,
      inventoryIdempotencyKey: `checkout:${idempotencyKey}`,
      requestFingerprint,
      createdAt: preparedChallengeContext.startedAt,
      lines,
      createChallenge: async (transaction, spec) =>
        challengeResult(
          await this.challengeCreation.executeInTransaction(
            transaction,
            spec,
            preparedChallengeContext,
          ),
        ),
    });
  }
}

export { CreateChallengeOrderUseCase as CreateChallengeCheckoutUseCase };
