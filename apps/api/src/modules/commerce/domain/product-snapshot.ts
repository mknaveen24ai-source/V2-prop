import type { JsonObject } from "@propfirm/contracts/api";
import { decimalFromString } from "@propfirm/shared/decimal";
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

  const expectedPrice = decimalFromString(accountSize).dividedBy(1000).toFixed(8);
  const basePrice = monetaryAmount(product.basePrice);
  if (basePrice !== expectedPrice) {
    throw commerceError(
      "CHALLENGE_PRODUCT_CONFIGURATION_INVALID",
      "Challenge product price contradicts canonical Product Rules",
    );
  }

  return Object.freeze({
    schemaVersion: 1,
    challengeProductId: product.id,
    challengeType: product.challengeType as CommerceChallengeType,
    accountSize,
    basePrice,
    currency: "USD" as const,
    productVersion: product.productVersion,
    ruleSnapshot: Object.freeze({ ...ruleSnapshot }),
    ruleSnapshotVersion,
  });
}
