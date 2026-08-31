import { createHash } from "node:crypto";
import type { ChallengeOrderId, ChallengeProductId, UserId } from "@propfirm/contracts/ids";
import type { Clock } from "@propfirm/shared/time";
import type { CreateChallengeUseCase } from "../../challenges/application/index.js";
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
  readonly challengeProductId: ChallengeProductId;
  readonly idempotencyKey: string;
  readonly quantity?: number;
  readonly couponCode?: string;
  readonly affiliateCode?: string;
}

function fingerprint(value: Record<string, string | null>): string {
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

  async execute(input: CreateChallengeOrderInput): Promise<ChallengeOrderCreationResult> {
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
    const rules = await this.ruleSnapshots.current();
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

    return this.persistence.createChallengeOrder({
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
}

export { CreateChallengeOrderUseCase as CreateChallengeCheckoutUseCase };
