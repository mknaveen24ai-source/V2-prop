import { randomUUID } from "node:crypto";
import type { JsonObject } from "@propfirm/contracts/api";
import type { ChallengeOrderId, UserId } from "@propfirm/contracts/ids";
import { withTransaction, type DatabaseClient, type DatabaseTransaction } from "@propfirm/database";
import { decimalFromString } from "@propfirm/shared/decimal";
import { challengeCreationTransactionForDatabaseTransaction } from "../../challenges/infrastructure/index.js";
import type {
  ChallengeCreationResultSnapshot,
  ChallengeOrderCreationResult,
  CommerceOrderPersistencePort,
  CreateChallengeOrderPersistenceInput,
  FulfillPaidOrderPersistenceInput,
  PaidOrderFulfillmentPersistencePort,
  PaidOrderFulfillmentResult,
} from "../application/index.js";
import {
  assertCheckoutCapacity,
  assertCouponApplicable,
  assertPaymentAuthorizesPaidOrder,
  affiliateRatePolicy,
  buildProductSnapshot,
  calculateCouponPricing,
  checkoutPricing,
  commerceError,
  priceWithoutDiscount,
  type ChallengeProductSnapshot,
  type CheckoutPricing,
} from "../domain/index.js";

interface IdempotencyRow extends Record<string, unknown> {
  readonly request_fingerprint: string;
  readonly status: string;
  readonly response_snapshot: JsonObject | null;
}
interface ProductRow extends Record<string, unknown> {
  readonly id: string;
  readonly product_version: number;
  readonly challenge_type: string;
  readonly account_size: string;
  readonly base_price: string;
  readonly currency: string;
  readonly status: string;
}
interface CouponRow extends Record<string, unknown> {
  readonly id: string;
  readonly code_normalized: string;
  readonly discount_type: "PERCENTAGE" | "FIXED";
  readonly discount_value: string;
  readonly minimum_purchase_amount: string | null;
  readonly active: boolean;
  readonly starts_at: Date | null;
  readonly expires_at: Date | null;
  readonly global_usage_limit: string | bigint | null;
  readonly usage_count: string | bigint;
  readonly reuse_policy: "ONE_TIME_PER_USER" | "REUSABLE";
  readonly version: string | bigint;
}
interface TextValueRow extends Record<string, unknown> {
  readonly value: string;
}
interface ExistsRow extends Record<string, unknown> {
  readonly exists: boolean;
}
interface CountRow extends Record<string, unknown> {
  readonly count: number;
}
interface LimitsRow extends Record<string, unknown> {
  readonly max_active_challenges_per_user: number;
  readonly max_funded_accounts_per_user: number;
}
interface AffiliateRow extends Record<string, unknown> {
  readonly affiliate_code_id: string;
  readonly affiliate_id: string;
  readonly code_status: string;
  readonly profile_status: string;
}
interface PaymentAuthorityRow extends Record<string, unknown> {
  readonly status: string;
  readonly purpose: string;
  readonly challenge_checkout_id: string | null;
}
interface CheckoutAuthorityRow extends Record<string, unknown> {
  readonly id: string;
  readonly user_id: string;
  readonly challenge_product_id: string;
  readonly quantity: number;
  readonly unit_base_amount: string;
  readonly unit_discount_amount: string;
  readonly unit_final_amount: string;
  readonly status: string;
  readonly total_final_amount: string;
}
interface ChildOrderRow extends Record<string, unknown> {
  readonly id: string;
  readonly public_order_id: string;
  readonly checkout_id: string;
  readonly user_id: string;
  readonly challenge_product_id: string;
  readonly base_amount: string;
  readonly discount_amount: string;
  readonly final_amount: string;
  readonly status: string;
  readonly product_snapshot: JsonObject;
}
interface UserRow extends Record<string, unknown> {
  readonly id: string;
}

interface AffiliateRecognitionRow extends Record<string, unknown> {
  readonly attribution_id: string;
  readonly affiliate_id: string;
  readonly buyer_user_id: string;
  readonly affiliate_user_id: string;
  readonly qualifying_purchase_count_projection: string | bigint;
  readonly commission_override_pct: string | null;
  readonly override_effective_at: Date | null;
}

interface AffiliateCommissionRow extends Record<string, unknown> {
  readonly affiliate_id: string;
  readonly challenge_order_id: string;
  readonly source_payment_id: string;
  readonly source_challenge_id: string;
}

function bigintValue(value: string | bigint): bigint {
  return typeof value === "bigint" ? value : BigInt(value);
}

function parseChallengeSnapshot(value: unknown): ChallengeCreationResultSnapshot | undefined {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw commerceError("STATE_CONFLICT", "Idempotency Challenge result is invalid");
  const row = value as Record<string, unknown>;
  for (const field of [
    "challengeId",
    "challengeStatus",
    "phaseId",
    "attemptId",
    "tradingAccountId",
    "publicAccountId",
  ] as const) {
    if (typeof row[field] !== "string")
      throw commerceError("STATE_CONFLICT", "Idempotency Challenge result is incomplete");
  }
  return row as unknown as ChallengeCreationResultSnapshot;
}

function parseCheckoutResult(snapshot: JsonObject | null): ChallengeOrderCreationResult {
  if (snapshot === null || !Array.isArray(snapshot["orders"]))
    throw commerceError("STATE_CONFLICT", "Checkout idempotency response snapshot is missing");
  for (const field of [
    "checkoutId",
    "publicCheckoutId",
    "status",
    "unitBaseAmount",
    "unitDiscountAmount",
    "unitFinalAmount",
    "totalBaseAmount",
    "totalDiscountAmount",
    "totalFinalAmount",
    "currency",
    "promotionType",
  ] as const) {
    if (typeof snapshot[field] !== "string")
      throw commerceError("STATE_CONFLICT", "Checkout idempotency response snapshot is incomplete");
  }
  if (typeof snapshot["quantity"] !== "number")
    throw commerceError("STATE_CONFLICT", "Checkout quantity snapshot is invalid");
  const orders = snapshot["orders"].map((value) => {
    if (value === null || typeof value !== "object" || Array.isArray(value))
      throw commerceError("STATE_CONFLICT", "Checkout child snapshot is invalid");
    const row = value as Record<string, unknown>;
    if (typeof row["orderId"] !== "string" || typeof row["publicOrderId"] !== "string")
      throw commerceError("STATE_CONFLICT", "Checkout child snapshot is incomplete");
    const challenge = parseChallengeSnapshot(row["challenge"]);
    return Object.freeze({
      orderId: row["orderId"] as ChallengeOrderId,
      publicOrderId: row["publicOrderId"],
      ...(challenge === undefined ? {} : { challenge }),
    });
  });
  const first = orders[0];
  if (first === undefined) throw commerceError("STATE_CONFLICT", "Checkout has no child snapshot");
  return Object.freeze({
    checkoutId: snapshot["checkoutId"] as string,
    publicCheckoutId: snapshot["publicCheckoutId"] as string,
    status: snapshot["status"] as "AWAITING_PAYMENT" | "COMPLETED",
    quantity: snapshot["quantity"],
    unitBaseAmount: snapshot["unitBaseAmount"] as string,
    unitDiscountAmount: snapshot["unitDiscountAmount"] as string,
    unitFinalAmount: snapshot["unitFinalAmount"] as string,
    totalBaseAmount: snapshot["totalBaseAmount"] as string,
    totalDiscountAmount: snapshot["totalDiscountAmount"] as string,
    totalFinalAmount: snapshot["totalFinalAmount"] as string,
    currency: "USD",
    promotionType: snapshot["promotionType"] as "NONE" | "COUPON" | "AFFILIATE",
    orders,
    orderId: first.orderId,
    publicOrderId: first.publicOrderId,
    baseAmount: snapshot["unitBaseAmount"] as string,
    discountAmount: snapshot["unitDiscountAmount"] as string,
    finalAmount: snapshot["totalFinalAmount"] as string,
    ...(first.challenge === undefined ? {} : { challenge: first.challenge }),
  });
}

async function appendOutbox(
  transaction: DatabaseTransaction,
  id: string,
  eventType: string,
  aggregateType: string,
  aggregateId: string,
  payload: JsonObject,
  occurredAt: Date,
): Promise<void> {
  await transaction.query(
    `INSERT INTO outbox_messages (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,published_at,attempt_count)
     VALUES ($1,$2,$3,$4,$5::jsonb,$6,$6,NULL,0)`,
    [id, eventType, aggregateType, aggregateId, JSON.stringify(payload), occurredAt],
  );
}

function challengeSpec(orderId: string, userId: string, snapshot: ChallengeProductSnapshot) {
  return {
    orderId: orderId as ChallengeOrderId,
    orderStatus: "COMPLETED",
    userId: userId as UserId,
    challengeType: snapshot.challengeType,
    accountSize: snapshot.accountSize,
    productVersion: snapshot.productVersion,
    ruleSnapshot: snapshot.ruleSnapshot,
    ruleSnapshotVersion: snapshot.ruleSnapshotVersion,
  } as const;
}

function validateStoredProductSnapshot(value: JsonObject): ChallengeProductSnapshot {
  if (
    value["schemaVersion"] !== 1 ||
    typeof value["challengeProductId"] !== "string" ||
    typeof value["challengeType"] !== "string" ||
    typeof value["accountSize"] !== "string" ||
    typeof value["basePrice"] !== "string" ||
    value["currency"] !== "USD" ||
    typeof value["productVersion"] !== "number" ||
    value["ruleSnapshot"] === null ||
    typeof value["ruleSnapshot"] !== "object" ||
    Array.isArray(value["ruleSnapshot"]) ||
    typeof value["ruleSnapshotVersion"] !== "number"
  ) {
    throw commerceError("STATE_CONFLICT", "ChallengeCheckout product snapshot is invalid");
  }
  return value as ChallengeProductSnapshot;
}

async function lockUser(transaction: DatabaseTransaction, userId: string): Promise<void> {
  const result = await transaction.query<UserRow>("SELECT id FROM users WHERE id = $1 FOR UPDATE", [
    userId,
  ]);
  if (result.rows[0] === undefined) throw commerceError("USER_NOT_FOUND", "User was not found");
}

async function recognizeAffiliateCommission(
  transaction: DatabaseTransaction,
  input: {
    readonly order: ChildOrderRow;
    readonly paymentId: string;
    readonly challengeId: string;
    readonly recognizedAt: Date;
  },
): Promise<void> {
  const attributionResult = await transaction.query<AffiliateRecognitionRow>(
    `SELECT attribution.id AS attribution_id,attribution.affiliate_id,
            attribution.buyer_user_id,profile.user_id AS affiliate_user_id,
            profile.qualifying_purchase_count_projection,profile.commission_override_pct,
            profile.override_effective_at
       FROM affiliate_attributions attribution
       JOIN affiliate_profiles profile ON profile.id=attribution.affiliate_id
      WHERE attribution.challenge_order_id=$1
      FOR UPDATE OF attribution,profile`,
    [input.order.id],
  );
  const attribution = attributionResult.rows[0];
  if (attribution === undefined) return;
  if (attribution.buyer_user_id === attribution.affiliate_user_id) return;

  const existingResult = await transaction.query<AffiliateCommissionRow>(
    `SELECT affiliate_id,challenge_order_id,source_payment_id,source_challenge_id
       FROM affiliate_commissions
      WHERE attribution_id=$1`,
    [attribution.attribution_id],
  );
  const existing = existingResult.rows[0];
  if (existing !== undefined) {
    if (
      existing.affiliate_id !== attribution.affiliate_id ||
      existing.challenge_order_id !== input.order.id ||
      existing.source_payment_id !== input.paymentId ||
      existing.source_challenge_id !== input.challengeId
    ) {
      throw commerceError(
        "AFFILIATE_COMMISSION_STATE_CONFLICT",
        "Affiliate commission authority is inconsistent",
      );
    }
    return;
  }

  const qualifyingPurchaseCount =
    bigintValue(attribution.qualifying_purchase_count_projection) + 1n;
  const overrideRate =
    attribution.commission_override_pct !== null &&
    attribution.override_effective_at !== null &&
    attribution.override_effective_at <= input.recognizedAt
      ? attribution.commission_override_pct
      : null;
  const rates = affiliateRatePolicy(qualifyingPurchaseCount, overrideRate);
  if (rates.tierRate === null || rates.effectiveRate === null) {
    throw commerceError("AFFILIATE_COUNT_INVALID", "Affiliate recognition count is invalid");
  }
  const commissionAmount = decimalFromString(input.order.final_amount)
    .times(decimalFromString(rates.effectiveRate))
    .dividedBy(100)
    .toDecimalPlaces(8, 4)
    .toFixed(8);
  const inserted = await transaction.query(
    `INSERT INTO affiliate_commissions
       (id,affiliate_id,challenge_order_id,attribution_id,source_payment_id,
        source_challenge_id,qualifying_purchase_count_snapshot,tier_rate,
        override_rate_snapshot,applied_rate,commission_basis,commission_amount,
        currency,recognized_at,created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'USD',$13,$13)
     ON CONFLICT (attribution_id) DO NOTHING`,
    [
      randomUUID(),
      attribution.affiliate_id,
      input.order.id,
      attribution.attribution_id,
      input.paymentId,
      input.challengeId,
      qualifyingPurchaseCount,
      rates.tierRate,
      overrideRate,
      rates.effectiveRate,
      input.order.final_amount,
      commissionAmount,
      input.recognizedAt,
    ],
  );
  if (inserted.rowCount !== 1) {
    throw commerceError(
      "AFFILIATE_COMMISSION_STATE_CONFLICT",
      "Affiliate commission changed during fulfillment",
    );
  }
  const projected = await transaction.query(
    `UPDATE affiliate_profiles
        SET qualifying_purchase_count_projection=$2,updated_at=$3,version=version+1
      WHERE id=$1`,
    [attribution.affiliate_id, qualifyingPurchaseCount, input.recognizedAt],
  );
  if (projected.rowCount !== 1) {
    throw commerceError(
      "AFFILIATE_COMMISSION_STATE_CONFLICT",
      "Affiliate commission projection update failed",
    );
  }
}

async function capacityFacts(transaction: DatabaseTransaction, userId: string) {
  const limitsResult = await transaction.query<LimitsRow>(
    "SELECT max_active_challenges_per_user,max_funded_accounts_per_user FROM platform_limits WHERE id = 1",
    [],
  );
  const limits = limitsResult.rows[0];
  if (limits === undefined || limitsResult.rows.length !== 1)
    throw commerceError(
      "PLATFORM_LIMITS_UNAVAILABLE",
      "Authoritative platform limits are unavailable",
    );
  const challenges = await transaction.query<CountRow>(
    "SELECT COUNT(*)::int AS count FROM challenges WHERE user_id=$1 AND status IN ('PENDING_ACTIVATION','ACTIVE','PENDING_ADMIN_REVIEW','HELD','RESET_PENDING')",
    [userId],
  );
  const reservations = await transaction.query<CountRow>(
    "SELECT COALESCE(SUM(quantity),0)::int AS count FROM challenge_checkouts WHERE user_id=$1 AND status='AWAITING_PAYMENT'",
    [userId],
  );
  const funded = await transaction.query<CountRow>(
    "SELECT COUNT(*)::int AS count FROM funded_accounts WHERE user_id=$1 AND status IN ('PENDING_MODE_SELECTION','PENDING_ACTIVATION','ACTIVE','PAYOUT_LOCKED','SCALING_REVIEW','HELD','RESET_PENDING')",
    [userId],
  );
  return {
    challengeCap: limits.max_active_challenges_per_user,
    fundedCap: limits.max_funded_accounts_per_user,
    openChallengeCount: challenges.rows[0]?.count ?? 0,
    reservedChallengeSlots: reservations.rows[0]?.count ?? 0,
    activeFundedCount: funded.rows[0]?.count ?? 0,
  };
}

function productSnapshot(row: ProductRow, input: CreateChallengeOrderPersistenceInput) {
  return buildProductSnapshot(
    {
      id: row.id,
      productVersion: row.product_version,
      challengeType: row.challenge_type,
      accountSize: row.account_size,
      basePrice: row.base_price,
      currency: row.currency,
      status: row.status,
    },
    input.ruleSnapshot,
    input.ruleSnapshotVersion,
  );
}

async function loadAndValidateCheckoutChildren(
  transaction: DatabaseTransaction,
  checkout: CheckoutAuthorityRow,
): Promise<readonly ChildOrderRow[]> {
  const result = await transaction.query<ChildOrderRow>(
    `SELECT id,public_order_id,checkout_id,user_id,challenge_product_id,base_amount,
            discount_amount,final_amount,status,product_snapshot
       FROM challenge_orders
      WHERE checkout_id=$1
      ORDER BY id
      FOR UPDATE`,
    [checkout.id],
  );
  if (result.rows.length !== checkout.quantity) {
    throw commerceError(
      "STATE_CONFLICT",
      "ChallengeCheckout child count does not match its persisted quantity",
    );
  }
  for (const child of result.rows) {
    if (
      child.checkout_id !== checkout.id ||
      child.user_id !== checkout.user_id ||
      child.challenge_product_id !== checkout.challenge_product_id ||
      child.base_amount !== checkout.unit_base_amount ||
      child.discount_amount !== checkout.unit_discount_amount ||
      child.final_amount !== checkout.unit_final_amount
    ) {
      throw commerceError(
        "STATE_CONFLICT",
        "ChallengeCheckout child does not match its authoritative checkout",
      );
    }
  }
  return result.rows;
}

export class DrizzleCommercePersistence
  implements CommerceOrderPersistencePort, PaidOrderFulfillmentPersistencePort
{
  constructor(private readonly database: DatabaseClient) {}

  createChallengeOrder(
    input: CreateChallengeOrderPersistenceInput,
  ): Promise<ChallengeOrderCreationResult> {
    return withTransaction(this.database.pool, async (transaction) => {
      await lockUser(transaction, input.userId);
      const claimed = await transaction.query(
        `INSERT INTO idempotency_records (scope,idempotency_key,actor_type,actor_id,request_fingerprint,status,created_at,updated_at)
         VALUES ('CHALLENGE_CHECKOUT_CREATE',$1,'USER',$2,$3,'IN_PROGRESS',$4,$4)
         ON CONFLICT (scope,idempotency_key) DO NOTHING`,
        [input.idempotencyOperationKey, input.userId, input.requestFingerprint, input.createdAt],
      );
      if (claimed.rowCount === 0) {
        const replayResult = await transaction.query<IdempotencyRow>(
          "SELECT request_fingerprint,status,response_snapshot FROM idempotency_records WHERE scope='CHALLENGE_CHECKOUT_CREATE' AND idempotency_key=$1 FOR UPDATE",
          [input.idempotencyOperationKey],
        );
        const replay = replayResult.rows[0];
        if (replay === undefined || replay.request_fingerprint !== input.requestFingerprint)
          throw commerceError("IDEMPOTENCY_CONFLICT", "Idempotency key payload differs");
        if (replay.status !== "COMPLETED")
          throw commerceError("STATE_CONFLICT", "Checkout idempotency operation is incomplete");
        return parseCheckoutResult(replay.response_snapshot);
      }

      assertCheckoutCapacity(input.quantity, await capacityFacts(transaction, input.userId));
      const productResult = await transaction.query<ProductRow>(
        "SELECT id,product_version,challenge_type,account_size,base_price,currency,status FROM challenge_products WHERE id=$1",
        [input.challengeProductId],
      );
      const product = productResult.rows[0];
      if (product === undefined)
        throw commerceError("CHALLENGE_PRODUCT_NOT_FOUND", "Challenge product was not found");
      const snapshot = productSnapshot(product, input);
      let unitPricing = priceWithoutDiscount(snapshot.basePrice);
      let promotionType: "NONE" | "COUPON" | "AFFILIATE" = "NONE";
      let coupon: CouponRow | undefined;
      let affiliate: AffiliateRow | undefined;

      if (input.couponCodeNormalized !== null) {
        promotionType = "COUPON";
        const couponResult = await transaction.query<CouponRow>(
          "SELECT id,code_normalized,discount_type,discount_value,minimum_purchase_amount,active,starts_at,expires_at,global_usage_limit,usage_count,reuse_policy,version FROM coupons WHERE code_normalized=$1 FOR UPDATE",
          [input.couponCodeNormalized],
        );
        coupon = couponResult.rows[0];
        if (coupon === undefined) throw commerceError("COUPON_NOT_FOUND", "Coupon was not found");
        if (coupon.reuse_policy === "ONE_TIME_PER_USER" && input.quantity !== 1)
          throw commerceError(
            "COUPON_QUANTITY_INVALID",
            "One-time-per-user coupons require quantity 1",
          );
        const types = await transaction.query<TextValueRow>(
          "SELECT challenge_type AS value FROM coupon_challenge_types WHERE coupon_id=$1",
          [coupon.id],
        );
        const sizes = await transaction.query<TextValueRow>(
          "SELECT account_size::text AS value FROM coupon_account_sizes WHERE coupon_id=$1",
          [coupon.id],
        );
        const prior = await transaction.query<ExistsRow>(
          "SELECT EXISTS (SELECT 1 FROM coupon_redemptions WHERE coupon_id=$1 AND user_id=$2) AS exists",
          [coupon.id, input.userId],
        );
        assertCouponApplicable({
          active: coupon.active,
          startsAt: coupon.starts_at,
          expiresAt: coupon.expires_at,
          globalUsageLimit:
            coupon.global_usage_limit === null ? null : bigintValue(coupon.global_usage_limit),
          usageCount: bigintValue(coupon.usage_count) + BigInt(input.quantity - 1),
          reusePolicy: coupon.reuse_policy,
          minimumPurchaseAmount: coupon.minimum_purchase_amount,
          applicableChallengeTypes: types.rows.map((row) => row.value),
          applicableAccountSizes: sizes.rows.map((row) => row.value),
          challengeType: snapshot.challengeType,
          accountSize: snapshot.accountSize,
          baseAmount: snapshot.basePrice,
          alreadyRedeemedByUser: prior.rows[0]?.exists ?? false,
          evaluatedAt: input.createdAt,
        });
        unitPricing = calculateCouponPricing(
          snapshot.basePrice,
          coupon.discount_type,
          coupon.discount_value,
        );
      } else if (input.affiliateCodeNormalized !== null) {
        promotionType = "AFFILIATE";
        const affiliateResult = await transaction.query<AffiliateRow>(
          "SELECT c.id AS affiliate_code_id,c.affiliate_id,c.status AS code_status,p.status AS profile_status FROM affiliate_codes c JOIN affiliate_profiles p ON p.id=c.affiliate_id WHERE c.code_normalized=$1 FOR SHARE OF c,p",
          [input.affiliateCodeNormalized],
        );
        affiliate = affiliateResult.rows[0];
        if (affiliate === undefined)
          throw commerceError("AFFILIATE_CODE_NOT_FOUND", "Affiliate code was not found");
        if (affiliate.code_status !== "ACTIVE")
          throw commerceError("AFFILIATE_CODE_INACTIVE", "Affiliate code is inactive");
        if (affiliate.profile_status !== "ACTIVE")
          throw commerceError("AFFILIATE_PROFILE_INACTIVE", "Affiliate profile is inactive");
      }

      const pricing: CheckoutPricing = checkoutPricing(unitPricing, input.quantity);
      const zeroDollar = pricing.finalAmount === "0.00000000";
      const checkoutStatus = zeroDollar ? "COMPLETED" : "AWAITING_PAYMENT";
      await transaction.query(
        `INSERT INTO challenge_checkouts (id,public_checkout_id,user_id,challenge_product_id,product_snapshot,quantity,unit_base_amount,unit_discount_amount,unit_final_amount,total_base_amount,total_discount_amount,total_final_amount,currency,code_application_type,status,idempotency_key,request_fingerprint,created_at,updated_at,completed_at,version)
         VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,$11,$12,'USD',$13,$14,$15,$16,$17,$17,$18,0)`,
        [
          input.checkoutId,
          input.publicCheckoutId,
          input.userId,
          input.challengeProductId,
          JSON.stringify(snapshot),
          input.quantity,
          pricing.unitBaseAmount,
          pricing.unitDiscountAmount,
          pricing.unitFinalAmount,
          pricing.baseAmount,
          pricing.discountAmount,
          pricing.finalAmount,
          promotionType,
          checkoutStatus,
          input.idempotencyOperationKey,
          input.requestFingerprint,
          input.createdAt,
          zeroDollar ? input.createdAt : null,
        ],
      );
      await appendOutbox(
        transaction,
        input.checkoutOutboxMessageId,
        "ChallengeCheckoutCreated",
        "ChallengeCheckout",
        input.checkoutId,
        {
          checkoutId: input.checkoutId,
          publicCheckoutId: input.publicCheckoutId,
          userId: input.userId,
          quantity: input.quantity,
          status: checkoutStatus,
          promotionType,
          totalFinalAmount: pricing.finalAmount,
          currency: "USD",
          createdAt: input.createdAt.toISOString(),
        },
        input.createdAt,
      );

      for (const child of input.children) {
        const orderStatus = zeroDollar ? "COMPLETED" : "AWAITING_PAYMENT";
        await transaction.query(
          `INSERT INTO challenge_orders (id,public_order_id,checkout_id,user_id,challenge_product_id,product_snapshot,base_amount,discount_amount,final_amount,currency,code_application_type,status,created_at,updated_at,completed_at,version)
           VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,'USD',$10,$11,$12,$12,$13,0)`,
          [
            child.orderId,
            child.publicOrderId,
            input.checkoutId,
            input.userId,
            input.challengeProductId,
            JSON.stringify(snapshot),
            pricing.unitBaseAmount,
            pricing.unitDiscountAmount,
            pricing.unitFinalAmount,
            promotionType,
            orderStatus,
            input.createdAt,
            zeroDollar ? input.createdAt : null,
          ],
        );
        await appendOutbox(
          transaction,
          child.orderOutboxMessageId,
          "ChallengeOrderCreated",
          "ChallengeOrder",
          child.orderId,
          {
            orderId: child.orderId,
            checkoutId: input.checkoutId,
            publicOrderId: child.publicOrderId,
            userId: input.userId,
            status: orderStatus,
            baseAmount: pricing.unitBaseAmount,
            discountAmount: pricing.unitDiscountAmount,
            finalAmount: pricing.unitFinalAmount,
            currency: "USD",
            createdAt: input.createdAt.toISOString(),
          },
          input.createdAt,
        );

        if (coupon !== undefined) {
          const couponSnapshot: JsonObject = {
            couponId: coupon.id,
            codeNormalized: coupon.code_normalized,
            codeUsed: input.couponCodeUsed ?? coupon.code_normalized,
            discountType: coupon.discount_type,
            discountValue: coupon.discount_value,
            minimumPurchaseAmount: coupon.minimum_purchase_amount,
            reusePolicy: coupon.reuse_policy,
            challengeType: snapshot.challengeType,
            accountSize: snapshot.accountSize,
            baseAmount: pricing.unitBaseAmount,
            discountAmount: pricing.unitDiscountAmount,
            finalAmount: pricing.unitFinalAmount,
            couponVersion: bigintValue(coupon.version).toString(),
            redeemedAt: input.createdAt.toISOString(),
          };
          await transaction.query(
            "INSERT INTO coupon_redemptions (id,coupon_id,user_id,challenge_order_id,base_amount,discount_amount,final_amount,coupon_snapshot,redeemed_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9)",
            [
              child.redemptionId,
              coupon.id,
              input.userId,
              child.orderId,
              pricing.unitBaseAmount,
              pricing.unitDiscountAmount,
              pricing.unitFinalAmount,
              JSON.stringify(couponSnapshot),
              input.createdAt,
            ],
          );
          await appendOutbox(
            transaction,
            child.promotionOutboxMessageId,
            "CouponRedeemed",
            "Coupon",
            coupon.id,
            {
              couponId: coupon.id,
              redemptionId: child.redemptionId,
              orderId: child.orderId,
              checkoutId: input.checkoutId,
              userId: input.userId,
              redeemedAt: input.createdAt.toISOString(),
            },
            input.createdAt,
          );
        }
        if (affiliate !== undefined) {
          await transaction.query(
            "INSERT INTO affiliate_attributions (id,affiliate_id,affiliate_code_id,challenge_order_id,buyer_user_id,code_used,attributed_at) VALUES ($1,$2,$3,$4,$5,$6,$7)",
            [
              child.attributionId,
              affiliate.affiliate_id,
              affiliate.affiliate_code_id,
              child.orderId,
              input.userId,
              input.affiliateCodeUsed ?? input.affiliateCodeNormalized,
              input.createdAt,
            ],
          );
          await appendOutbox(
            transaction,
            child.promotionOutboxMessageId,
            "AffiliateAttributed",
            "Affiliate",
            affiliate.affiliate_id,
            {
              attributionId: child.attributionId,
              affiliateId: affiliate.affiliate_id,
              affiliateCodeId: affiliate.affiliate_code_id,
              orderId: child.orderId,
              checkoutId: input.checkoutId,
              buyerUserId: input.userId,
              codeUsed: input.affiliateCodeUsed ?? input.affiliateCodeNormalized,
              attributedAt: input.createdAt.toISOString(),
            },
            input.createdAt,
          );
        }
      }

      if (coupon !== undefined) {
        const consumed = await transaction.query(
          "UPDATE coupons SET usage_count=usage_count+$2,version=version+1,updated_at=$3 WHERE id=$1 AND (global_usage_limit IS NULL OR usage_count+$2<=global_usage_limit)",
          [coupon.id, input.quantity, input.createdAt],
        );
        if (consumed.rowCount !== 1)
          throw commerceError("COUPON_USAGE_EXCEEDED", "Coupon global usage limit is exhausted");
      }
      const persistedCheckout: CheckoutAuthorityRow = {
        id: input.checkoutId,
        user_id: input.userId,
        challenge_product_id: input.challengeProductId,
        quantity: input.quantity,
        unit_base_amount: pricing.unitBaseAmount,
        unit_discount_amount: pricing.unitDiscountAmount,
        unit_final_amount: pricing.unitFinalAmount,
        status: checkoutStatus,
        total_final_amount: pricing.finalAmount,
      };
      const authoritativeChildren = await loadAndValidateCheckoutChildren(
        transaction,
        persistedCheckout,
      );
      const orderResults: Array<{
        orderId: ChallengeOrderId;
        publicOrderId: string;
        challenge?: ChallengeCreationResultSnapshot;
      }> = [];
      for (const child of authoritativeChildren) {
        const challenge = zeroDollar
          ? await input.createChallenge(
              challengeCreationTransactionForDatabaseTransaction(transaction),
              challengeSpec(
                child.id,
                child.user_id,
                validateStoredProductSnapshot(child.product_snapshot),
              ),
            )
          : undefined;
        orderResults.push(
          Object.freeze({
            orderId: child.id as ChallengeOrderId,
            publicOrderId: child.public_order_id,
            ...(challenge === undefined ? {} : { challenge }),
          }),
        );
      }
      const firstOrder = orderResults[0];
      if (firstOrder === undefined)
        throw commerceError("STATE_CONFLICT", "Checkout has no child order");
      const result: ChallengeOrderCreationResult = Object.freeze({
        checkoutId: input.checkoutId,
        publicCheckoutId: input.publicCheckoutId,
        status: checkoutStatus,
        quantity: input.quantity,
        unitBaseAmount: pricing.unitBaseAmount,
        unitDiscountAmount: pricing.unitDiscountAmount,
        unitFinalAmount: pricing.unitFinalAmount,
        totalBaseAmount: pricing.baseAmount,
        totalDiscountAmount: pricing.discountAmount,
        totalFinalAmount: pricing.finalAmount,
        currency: "USD",
        promotionType,
        orders: Object.freeze(orderResults),
        orderId: firstOrder.orderId,
        publicOrderId: firstOrder.publicOrderId,
        baseAmount: pricing.unitBaseAmount,
        discountAmount: pricing.unitDiscountAmount,
        finalAmount: pricing.finalAmount,
        ...(firstOrder.challenge === undefined ? {} : { challenge: firstOrder.challenge }),
      });
      await transaction.query(
        "UPDATE idempotency_records SET status='COMPLETED',result_reference_type='ChallengeCheckout',result_reference_id=$2,response_snapshot=$3::jsonb,updated_at=$4 WHERE scope='CHALLENGE_CHECKOUT_CREATE' AND idempotency_key=$1",
        [input.idempotencyOperationKey, input.checkoutId, JSON.stringify(result), input.createdAt],
      );
      return result;
    });
  }

  async fulfillPaidOrder(
    input: FulfillPaidOrderPersistenceInput,
  ): Promise<PaidOrderFulfillmentResult> {
    const ownerResult = await this.database.query<UserRow>(
      "SELECT user_id AS id FROM challenge_checkouts WHERE id=$1",
      [input.checkoutId],
    );
    const userId = ownerResult.rows[0]?.id;
    if (userId === undefined)
      throw commerceError("CHALLENGE_CHECKOUT_NOT_FOUND", "ChallengeCheckout was not found");
    return withTransaction(this.database.pool, async (transaction) => {
      await lockUser(transaction, userId);
      await capacityFacts(transaction, userId);
      const paymentResult = await transaction.query<PaymentAuthorityRow>(
        "SELECT status,purpose,challenge_checkout_id FROM payments WHERE id=$1 FOR UPDATE",
        [input.paymentId],
      );
      const payment = paymentResult.rows[0];
      assertPaymentAuthorizesPaidOrder(
        payment === undefined
          ? undefined
          : {
              status: payment.status,
              purpose: payment.purpose,
              challengeCheckoutId: payment.challenge_checkout_id,
            },
        input.checkoutId,
      );
      const checkoutResult = await transaction.query<CheckoutAuthorityRow>(
        "SELECT id,user_id,challenge_product_id,quantity,unit_base_amount,unit_discount_amount,unit_final_amount,status,total_final_amount FROM challenge_checkouts WHERE id=$1 FOR UPDATE",
        [input.checkoutId],
      );
      const checkout = checkoutResult.rows[0];
      if (checkout === undefined)
        throw commerceError("CHALLENGE_CHECKOUT_NOT_FOUND", "ChallengeCheckout was not found");
      if (checkout.total_final_amount === "0.00000000")
        throw commerceError(
          "CHALLENGE_CHECKOUT_NOT_PAYABLE",
          "Zero-dollar checkout needs no Payment",
        );
      if (checkout.status !== "AWAITING_PAYMENT" && checkout.status !== "COMPLETED")
        throw commerceError(
          "CHALLENGE_CHECKOUT_STATE_INVALID",
          "ChallengeCheckout cannot be fulfilled",
        );
      const children = await loadAndValidateCheckoutChildren(transaction, checkout);
      const orders = [];
      for (const order of children) {
        if (order.status !== "AWAITING_PAYMENT" && order.status !== "COMPLETED")
          throw commerceError("STATE_CONFLICT", "ChallengeCheckout child order is incompatible");
        if (order.status === "AWAITING_PAYMENT")
          await transaction.query(
            "UPDATE challenge_orders SET status='COMPLETED',completed_at=$2,updated_at=$2,version=version+1 WHERE id=$1 AND status='AWAITING_PAYMENT'",
            [order.id, input.fulfilledAt],
          );
        const challenge = await input.createChallenge(
          challengeCreationTransactionForDatabaseTransaction(transaction),
          challengeSpec(
            order.id,
            order.user_id,
            validateStoredProductSnapshot(order.product_snapshot),
          ),
        );
        await recognizeAffiliateCommission(transaction, {
          order,
          paymentId: input.paymentId,
          challengeId: challenge.challengeId,
          recognizedAt: input.fulfilledAt,
        });
        orders.push(
          Object.freeze({
            orderId: order.id as ChallengeOrderId,
            publicOrderId: order.public_order_id,
            challenge,
          }),
        );
      }
      if (checkout.status === "AWAITING_PAYMENT")
        await transaction.query(
          "UPDATE challenge_checkouts SET status='COMPLETED',completed_at=$2,updated_at=$2,version=version+1 WHERE id=$1 AND status='AWAITING_PAYMENT'",
          [input.checkoutId, input.fulfilledAt],
        );
      const firstOrder = orders[0];
      if (firstOrder === undefined)
        throw commerceError("STATE_CONFLICT", "Checkout has no child order");
      return Object.freeze({
        checkoutId: input.checkoutId,
        status: "COMPLETED",
        orders: Object.freeze(orders),
        challenge: firstOrder.challenge,
      });
    });
  }
}
