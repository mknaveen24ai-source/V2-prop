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
      promotionType,
      couponCodeNormalized,
      affiliateCodeNormalized,
    });
    const rules = await this.ruleSnapshots.current();
    const orderId = this.ids.generate() as ChallengeOrderId;
    let publicOrderId = this.ids.generate();
    if (publicOrderId === orderId) publicOrderId = this.ids.generate();
    if (publicOrderId === orderId) {
      throw commerceError(
        "PUBLIC_ORDER_ID_GENERATION_FAILED",
        "Public order identity must differ from the internal order identity",
      );
    }

    return this.persistence.createChallengeOrder({
      orderId,
      publicOrderId,
      redemptionId: this.ids.generate(),
      attributionId: this.ids.generate(),
      outboxMessageIds: [this.ids.generate(), this.ids.generate(), this.ids.generate()],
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
      createdAt: this.clock.now(),
      createChallenge: async (transaction, spec) =>
        challengeResult(await this.challengeCreation.executeInTransaction(transaction, spec)),
    });
  }
}
