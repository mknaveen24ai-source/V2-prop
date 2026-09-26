import type { JsonObject } from "@propfirm/contracts/api";
import { decimalFromString } from "@propfirm/shared/decimal";
import { PIPZORA_PRICES, type PipzoraAccountSize } from "@propfirm/shared/challenge-products";
import {
  CANONICAL_ACCOUNT_SIZES,
  COMMERCE_CHALLENGE_TYPES,
  commerceError,
  type CommerceChallengeType,
} from "./commerce-domain.js";
import { monetaryAmount } from "./order-pricing.js";

export interface PersistedChallengeProduct {
  readonly id: string;
  readonly productVersion: number;
  readonly challengeType: string;
  readonly accountSize: string;
  readonly basePrice: string;
  readonly currency: string;
  readonly status: string;
  readonly modelId?: string | null;
  readonly modelRuleVersionId?: string | null;
}

export interface ChallengeProductSnapshot extends JsonObject {
  readonly schemaVersion: number;
  readonly challengeProductId: string;
  readonly challengeType: CommerceChallengeType;
  readonly accountSize: string;
  readonly basePrice: string;
  readonly currency: "USD";
  readonly productVersion: number;
  readonly ruleSnapshot: JsonObject;
  readonly ruleSnapshotVersion: number;
  readonly challengeModelId?: string;
  readonly modelId?: string;
  readonly modelRuleVersionId?: string;
}

export function buildProductSnapshot(
  product: PersistedChallengeProduct,
  ruleSnapshot: JsonObject,
  ruleSnapshotVersion: number,
): ChallengeProductSnapshot {
  if (product.status !== "ACTIVE") {
    throw commerceError("CHALLENGE_PRODUCT_NOT_ACTIVE", "Challenge product is not ACTIVE");
  }
  if (!COMMERCE_CHALLENGE_TYPES.includes(product.challengeType as CommerceChallengeType)) {
    throw commerceError(
      "CHALLENGE_PRODUCT_CONFIGURATION_INVALID",
      "Challenge product type is not supported",
    );
  }
  const accountSize = monetaryAmount(product.accountSize);
  if (!CANONICAL_ACCOUNT_SIZES.includes(accountSize as (typeof CANONICAL_ACCOUNT_SIZES)[number])) {
    throw commerceError(
      "CHALLENGE_PRODUCT_CONFIGURATION_INVALID",
      "Challenge product account size is not a canonical launch size",
    );
  }
  if (product.currency !== "USD") {
    throw commerceError(
      "CHALLENGE_PRODUCT_CONFIGURATION_INVALID",
      "Challenge product currency must be USD",
    );
  }
  if (!Number.isInteger(product.productVersion) || product.productVersion < 1) {
    throw commerceError(
      "CHALLENGE_PRODUCT_CONFIGURATION_INVALID",
      "Challenge product version must be positive",
    );
  }
  if (!Number.isInteger(ruleSnapshotVersion) || ruleSnapshotVersion < 1) {
    throw commerceError(
      "CHALLENGE_RULE_CONFIGURATION_INVALID",
      "Challenge rule snapshot version must be positive",
    );
  }

  const canonicalModelId = ruleSnapshot["challengeModelId"];
  const canonicalRuleVersionId = ruleSnapshot["modelRuleVersionId"];
  const canonicalModelCode = ruleSnapshot["modelId"];
  const isPipzoraProduct = product.modelId !== null && product.modelId !== undefined;
  if (
    isPipzoraProduct &&
    (typeof canonicalModelId !== "string" ||
      typeof canonicalRuleVersionId !== "string" ||
      typeof canonicalModelCode !== "string" ||
      canonicalModelId !== product.modelId ||
      canonicalRuleVersionId !== product.modelRuleVersionId)
  ) {
    throw commerceError(
      "CHALLENGE_PRODUCT_CONFIGURATION_INVALID",
      "Challenge product and active model rule authority do not match",
    );
  }
  const expectedPrice = isPipzoraProduct
    ? PIPZORA_PRICES[accountSize as PipzoraAccountSize]
    : decimalFromString(accountSize).dividedBy(1000).toFixed(8);
  const basePrice = monetaryAmount(product.basePrice);
  if (basePrice !== expectedPrice) {
    throw commerceError(
      "CHALLENGE_PRODUCT_CONFIGURATION_INVALID",
      "Challenge product price contradicts canonical Product Rules",
    );
  }

  return Object.freeze({
    schemaVersion: isPipzoraProduct ? 2 : 1,
    challengeProductId: product.id,
    challengeType: product.challengeType as CommerceChallengeType,
    accountSize,
    basePrice,
    currency: "USD" as const,
    productVersion: product.productVersion,
    ruleSnapshot: Object.freeze({ ...ruleSnapshot }),
    ruleSnapshotVersion,
    ...(isPipzoraProduct
      ? {
          challengeModelId: canonicalModelId as string,
          modelId: canonicalModelCode as string,
          modelRuleVersionId: canonicalRuleVersionId as string,
        }
      : {}),
  });
}
