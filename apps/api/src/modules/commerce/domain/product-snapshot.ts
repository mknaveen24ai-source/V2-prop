import type { JsonObject } from "@propfirm/contracts/api";
import { approvedUnitPrice } from "@propfirm/shared/challenge-products";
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
  readonly billingKind?: "ONE_TIME" | "WEEKLY";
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

/** The model each plan is sold under (spec 4.4; the rule resolver applies the same pairing). */
const MODEL_CODE_BY_CHALLENGE_TYPE: Readonly<Record<CommerceChallengeType, string>> = Object.freeze(
  {
    ONE_STEP: "PROP_VENTURAS_ONE_STEP",
    TWO_STEP: "PROP_VENTURAS_TWO_STEP",
  },
);

export function buildProductSnapshot(
  product: PersistedChallengeProduct,
  ruleSnapshot: JsonObject,
  ruleSnapshotVersion: number,
): ChallengeProductSnapshot {
  if (product.status !== "ACTIVE") {
    throw commerceError("CHALLENGE_PRODUCT_NOT_ACTIVE", "Challenge product is not ACTIVE");
  }
  if (
    !COMMERCE_CHALLENGE_TYPES.includes(product.challengeType as CommerceChallengeType) ||
    product.billingKind !== "WEEKLY"
  ) {
    throw commerceError(
      "CHALLENGE_PRODUCT_CONFIGURATION_INVALID",
      "Challenge product type is not supported",
    );
  }
  const challengeType = product.challengeType as CommerceChallengeType;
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
  if (
    typeof product.modelId !== "string" ||
    typeof product.modelRuleVersionId !== "string" ||
    typeof canonicalModelId !== "string" ||
    typeof canonicalRuleVersionId !== "string" ||
    typeof canonicalModelCode !== "string" ||
    canonicalModelCode !== MODEL_CODE_BY_CHALLENGE_TYPE[challengeType] ||
    canonicalModelId !== product.modelId ||
    canonicalRuleVersionId !== product.modelRuleVersionId
  ) {
    throw commerceError(
      "CHALLENGE_PRODUCT_CONFIGURATION_INVALID",
      "Challenge product and active model rule authority do not match",
    );
  }
  // Spec 9.1 / D-73: the catalog row carries the founder-approved rolling unit price of its plan and
  // size, the version 1 price that `flipRollingCatalog` writes once at activation. An Admin price
  // publication (D14) changes only `subscription_price_versions`; the amount charged is always the
  // PUBLISHED version read by rolling billing, never this catalog value.
  const expectedPrice = approvedUnitPrice(challengeType, accountSize);
  const basePrice = monetaryAmount(product.basePrice);
  if (basePrice !== expectedPrice) {
    throw commerceError(
      "CHALLENGE_PRODUCT_CONFIGURATION_INVALID",
      "Challenge product price contradicts canonical Product Rules",
    );
  }

  return Object.freeze({
    schemaVersion: 2,
    challengeProductId: product.id,
    challengeType,
    accountSize,
    basePrice,
    currency: "USD" as const,
    productVersion: product.productVersion,
    ruleSnapshot: Object.freeze({ ...ruleSnapshot }),
    ruleSnapshotVersion,
    challengeModelId: canonicalModelId,
    modelId: canonicalModelCode,
    modelRuleVersionId: canonicalRuleVersionId,
  });
}
