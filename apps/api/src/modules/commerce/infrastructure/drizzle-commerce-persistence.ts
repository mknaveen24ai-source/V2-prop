import type { JsonObject } from "@propfirm/contracts/api";
import type { ChallengeOrderId, UserId } from "@propfirm/contracts/ids";
import { withTransaction, type DatabaseClient, type DatabaseTransaction } from "@propfirm/database";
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
  assertCouponApplicable,
  assertPaymentAuthorizesPaidOrder,
  buildProductSnapshot,
  calculateCouponPricing,
  commerceError,
  priceWithoutDiscount,
  type ChallengeProductSnapshot,
  type OrderPricing,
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

interface AffiliateRow extends Record<string, unknown> {
  readonly affiliate_code_id: string;
  readonly affiliate_id: string;
  readonly code_status: string;
  readonly profile_status: string;
}

interface PaymentAuthorityRow extends Record<string, unknown> {
  readonly status: string;
  readonly purpose: string;
  readonly challenge_order_id: string | null;
}

interface OrderAuthorityRow extends Record<string, unknown> {
  readonly id: string;
  readonly user_id: string;
  readonly status: string;
  readonly final_amount: string;
  readonly product_snapshot: JsonObject;
}

function bigintValue(value: string | bigint): bigint {
  return typeof value === "bigint" ? value : BigInt(value);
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

function parseChallengeSnapshot(value: unknown): ChallengeCreationResultSnapshot | undefined {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw commerceError("STATE_CONFLICT", "Idempotency Challenge result is invalid");
  }
  const row = value as Record<string, unknown>;
  const fields = [
    "challengeId",
    "challengeStatus",
    "phaseId",
    "attemptId",
    "tradingAccountId",
    "publicAccountId",
  ] as const;
  for (const field of fields) {
    if (typeof row[field] !== "string") {
      throw commerceError("STATE_CONFLICT", "Idempotency Challenge result is incomplete");
    }
  }
  return row as unknown as ChallengeCreationResultSnapshot;
}

function parseOrderResult(snapshot: JsonObject | null): ChallengeOrderCreationResult {
  if (snapshot === null) {
    throw commerceError("STATE_CONFLICT", "Idempotency response snapshot is missing");
  }
  const required = [
    "orderId",
    "publicOrderId",
    "status",
    "baseAmount",
    "discountAmount",
    "finalAmount",
    "currency",
    "promotionType",
  ] as const;
  for (const field of required) {
    if (typeof snapshot[field] !== "string") {
      throw commerceError("STATE_CONFLICT", "Idempotency response snapshot is incomplete");
    }
  }
  const challenge = parseChallengeSnapshot(snapshot["challenge"]);
  return Object.freeze({
    orderId: snapshot["orderId"] as ChallengeOrderId,
    publicOrderId: snapshot["publicOrderId"] as string,
    status: snapshot["status"] as "CREATED" | "COMPLETED",
    baseAmount: snapshot["baseAmount"] as string,
    discountAmount: snapshot["discountAmount"] as string,
    finalAmount: snapshot["finalAmount"] as string,
    currency: snapshot["currency"] as "USD",
    promotionType: snapshot["promotionType"] as "NONE" | "COUPON" | "AFFILIATE",
    ...(challenge === undefined ? {} : { challenge }),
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
    `INSERT INTO outbox_messages
       (id, event_type, aggregate_type, aggregate_id, payload, created_at, available_at,
        published_at, attempt_count)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, $6, NULL, 0)`,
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
    throw commerceError("STATE_CONFLICT", "ChallengeOrder product snapshot is invalid");
  }
  return value as ChallengeProductSnapshot;
}

export class DrizzleCommercePersistence
  implements CommerceOrderPersistencePort, PaidOrderFulfillmentPersistencePort
{
  constructor(private readonly database: DatabaseClient) {}

  createChallengeOrder(
    input: CreateChallengeOrderPersistenceInput,
  ): Promise<ChallengeOrderCreationResult> {
    return withTransaction(this.database.pool, async (transaction) => {
      const claimed = await transaction.query(
        `INSERT INTO idempotency_records
           (scope, idempotency_key, actor_type, actor_id, request_fingerprint, status,
            created_at, updated_at)
         VALUES ('CHALLENGE_ORDER_CREATE', $1, 'USER', $2, $3, 'IN_PROGRESS', $4, $4)
         ON CONFLICT (scope, idempotency_key) DO NOTHING`,
        [input.idempotencyOperationKey, input.userId, input.requestFingerprint, input.createdAt],
      );
      if (claimed.rowCount === 0) {
        const replayResult = await transaction.query<IdempotencyRow>(
          `SELECT request_fingerprint, status, response_snapshot
             FROM idempotency_records
            WHERE scope = 'CHALLENGE_ORDER_CREATE' AND idempotency_key = $1
            FOR UPDATE`,
          [input.idempotencyOperationKey],
        );
        const replay = replayResult.rows[0];
        if (replay === undefined || replay.request_fingerprint !== input.requestFingerprint) {
          throw commerceError("IDEMPOTENCY_CONFLICT", "Idempotency key payload differs");
        }
        if (replay.status !== "COMPLETED") {
          throw commerceError("STATE_CONFLICT", "Checkout idempotency operation is incomplete");
        }
        return parseOrderResult(replay.response_snapshot);
      }

      const productResult = await transaction.query<ProductRow>(
        `SELECT id, product_version, challenge_type, account_size, base_price, currency, status
           FROM challenge_products
          WHERE id = $1`,
        [input.challengeProductId],
      );
      const product = productResult.rows[0];
      if (product === undefined) {
        throw commerceError("CHALLENGE_PRODUCT_NOT_FOUND", "Challenge product was not found");
      }
      const snapshot = productSnapshot(product, input);
      let pricing: OrderPricing = priceWithoutDiscount(snapshot.basePrice);
      let promotionType: "NONE" | "COUPON" | "AFFILIATE" = "NONE";
      let coupon: CouponRow | undefined;
      let affiliate: AffiliateRow | undefined;

      if (input.couponCodeNormalized !== null) {
        promotionType = "COUPON";
        const couponResult = await transaction.query<CouponRow>(
          `SELECT id, code_normalized, discount_type, discount_value, minimum_purchase_amount,
                  active, starts_at, expires_at, global_usage_limit, usage_count, reuse_policy,
                  version
             FROM coupons
            WHERE code_normalized = $1
            FOR UPDATE`,
          [input.couponCodeNormalized],
        );
        coupon = couponResult.rows[0];
        if (coupon === undefined) throw commerceError("COUPON_NOT_FOUND", "Coupon was not found");
        const types = await transaction.query<TextValueRow>(
          "SELECT challenge_type AS value FROM coupon_challenge_types WHERE coupon_id = $1",
          [coupon.id],
        );
        const sizes = await transaction.query<TextValueRow>(
          "SELECT account_size::text AS value FROM coupon_account_sizes WHERE coupon_id = $1",
          [coupon.id],
        );
        const prior = await transaction.query<ExistsRow>(
          `SELECT EXISTS (
             SELECT 1 FROM coupon_redemptions WHERE coupon_id = $1 AND user_id = $2
           ) AS exists`,
          [coupon.id, input.userId],
        );
        assertCouponApplicable({
          active: coupon.active,
          startsAt: coupon.starts_at,
          expiresAt: coupon.expires_at,
          globalUsageLimit:
            coupon.global_usage_limit === null ? null : bigintValue(coupon.global_usage_limit),
          usageCount: bigintValue(coupon.usage_count),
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
        pricing = calculateCouponPricing(
          snapshot.basePrice,
          coupon.discount_type,
          coupon.discount_value,
        );
      } else if (input.affiliateCodeNormalized !== null) {
        promotionType = "AFFILIATE";
        const affiliateResult = await transaction.query<AffiliateRow>(
          `SELECT c.id AS affiliate_code_id, c.affiliate_id, c.status AS code_status,
                  p.status AS profile_status
             FROM affiliate_codes c
             JOIN affiliate_profiles p ON p.id = c.affiliate_id
            WHERE c.code_normalized = $1
            FOR SHARE OF c, p`,
          [input.affiliateCodeNormalized],
        );
        affiliate = affiliateResult.rows[0];
        if (affiliate === undefined) {
          throw commerceError("AFFILIATE_CODE_NOT_FOUND", "Affiliate code was not found");
        }
        if (affiliate.code_status !== "ACTIVE") {
          throw commerceError("AFFILIATE_CODE_INACTIVE", "Affiliate code is inactive");
        }
        if (affiliate.profile_status !== "ACTIVE") {
          throw commerceError("AFFILIATE_PROFILE_INACTIVE", "Affiliate profile is inactive");
        }
      }

      const zeroDollar = pricing.finalAmount === "0.00000000";
      const orderStatus = zeroDollar ? "COMPLETED" : "CREATED";
      await transaction.query(
        `INSERT INTO challenge_orders
           (id, public_order_id, user_id, challenge_product_id, product_snapshot,
            base_amount, discount_amount, final_amount, currency, code_application_type,
            status, created_at, updated_at, completed_at, version)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, 'USD', $9, $10, $11, $11, $12, 0)`,
        [
          input.orderId,
          input.publicOrderId,
          input.userId,
          input.challengeProductId,
          JSON.stringify(snapshot),
          pricing.baseAmount,
          pricing.discountAmount,
          pricing.finalAmount,
          promotionType,
          orderStatus,
          input.createdAt,
          zeroDollar ? input.createdAt : null,
        ],
      );
      await appendOutbox(
        transaction,
        input.outboxMessageIds[0],
        "ChallengeOrderCreated",
        "ChallengeOrder",
        input.orderId,
        {
          orderId: input.orderId,
          publicOrderId: input.publicOrderId,
          userId: input.userId,
          status: orderStatus,
          promotionType,
          baseAmount: pricing.baseAmount,
          discountAmount: pricing.discountAmount,
          finalAmount: pricing.finalAmount,
          currency: "USD",
          createdAt: input.createdAt.toISOString(),
        },
        input.createdAt,
      );

      if (coupon !== undefined) {
        const snapshotPayload: JsonObject = {
          couponId: coupon.id,
          codeNormalized: coupon.code_normalized,
          codeUsed: input.couponCodeUsed ?? coupon.code_normalized,
          discountType: coupon.discount_type,
          discountValue: coupon.discount_value,
          minimumPurchaseAmount: coupon.minimum_purchase_amount,
          reusePolicy: coupon.reuse_policy,
          globalUsageLimit:
            coupon.global_usage_limit === null
              ? null
              : bigintValue(coupon.global_usage_limit).toString(),
          challengeType: snapshot.challengeType,
          accountSize: snapshot.accountSize,
          baseAmount: pricing.baseAmount,
          discountAmount: pricing.discountAmount,
          finalAmount: pricing.finalAmount,
          couponVersion: bigintValue(coupon.version).toString(),
          redeemedAt: input.createdAt.toISOString(),
        };
        await transaction.query(
          `INSERT INTO coupon_redemptions
             (id, coupon_id, user_id, challenge_order_id, base_amount, discount_amount,
              final_amount, coupon_snapshot, redeemed_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)`,
          [
            input.redemptionId,
            coupon.id,
            input.userId,
            input.orderId,
            pricing.baseAmount,
            pricing.discountAmount,
            pricing.finalAmount,
            JSON.stringify(snapshotPayload),
            input.createdAt,
          ],
        );
        const consumed = await transaction.query(
          `UPDATE coupons
              SET usage_count = usage_count + 1, version = version + 1, updated_at = $2
            WHERE id = $1
              AND (global_usage_limit IS NULL OR usage_count < global_usage_limit)`,
          [coupon.id, input.createdAt],
        );
        if (consumed.rowCount !== 1) {
          throw commerceError("COUPON_USAGE_EXCEEDED", "Coupon global usage limit is exhausted");
        }
        await appendOutbox(
          transaction,
          input.outboxMessageIds[1],
          "CouponRedeemed",
          "Coupon",
          coupon.id,
          {
            couponId: coupon.id,
            redemptionId: input.redemptionId,
            orderId: input.orderId,
            userId: input.userId,
            redeemedAt: input.createdAt.toISOString(),
          },
          input.createdAt,
        );
      }

      if (affiliate !== undefined) {
        await transaction.query(
          `INSERT INTO affiliate_attributions
             (id, affiliate_id, affiliate_code_id, challenge_order_id, buyer_user_id,
              code_used, attributed_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            input.attributionId,
            affiliate.affiliate_id,
            affiliate.affiliate_code_id,
            input.orderId,
            input.userId,
            input.affiliateCodeUsed ?? input.affiliateCodeNormalized,
            input.createdAt,
          ],
        );
        await appendOutbox(
          transaction,
          input.outboxMessageIds[1],
          "AffiliateAttributed",
          "Affiliate",
          affiliate.affiliate_id,
          {
            attributionId: input.attributionId,
            affiliateId: affiliate.affiliate_id,
            affiliateCodeId: affiliate.affiliate_code_id,
            orderId: input.orderId,
            buyerUserId: input.userId,
            codeUsed: input.affiliateCodeUsed ?? input.affiliateCodeNormalized,
            attributedAt: input.createdAt.toISOString(),
          },
          input.createdAt,
        );
      }

      const challenge = zeroDollar
        ? await input.createChallenge(
            challengeCreationTransactionForDatabaseTransaction(transaction),
            challengeSpec(input.orderId, input.userId, snapshot),
          )
        : undefined;
      const result: ChallengeOrderCreationResult = Object.freeze({
        orderId: input.orderId,
        publicOrderId: input.publicOrderId,
        status: orderStatus,
        baseAmount: pricing.baseAmount,
        discountAmount: pricing.discountAmount,
        finalAmount: pricing.finalAmount,
        currency: "USD",
        promotionType,
        ...(challenge === undefined ? {} : { challenge }),
      });
      await transaction.query(
        `UPDATE idempotency_records
            SET status = 'COMPLETED', result_reference_type = 'ChallengeOrder',
                result_reference_id = $2, response_snapshot = $3::jsonb, updated_at = $4
          WHERE scope = 'CHALLENGE_ORDER_CREATE' AND idempotency_key = $1`,
        [input.idempotencyOperationKey, input.orderId, JSON.stringify(result), input.createdAt],
      );
      return result;
    });
  }

  fulfillPaidOrder(input: FulfillPaidOrderPersistenceInput): Promise<PaidOrderFulfillmentResult> {
    return withTransaction(this.database.pool, async (transaction) => {
      const paymentResult = await transaction.query<PaymentAuthorityRow>(
        `SELECT status, purpose, challenge_order_id FROM payments WHERE id = $1 FOR UPDATE`,
        [input.paymentId],
      );
      const payment = paymentResult.rows[0];
      assertPaymentAuthorizesPaidOrder(
        payment === undefined
          ? undefined
          : {
              status: payment.status,
              purpose: payment.purpose,
              challengeOrderId: payment.challenge_order_id,
            },
        input.orderId,
      );
      const orderResult = await transaction.query<OrderAuthorityRow>(
        `SELECT id, user_id, status, final_amount, product_snapshot
           FROM challenge_orders WHERE id = $1 FOR UPDATE`,
        [input.orderId],
      );
      const order = orderResult.rows[0];
      if (order === undefined) {
        throw commerceError("CHALLENGE_ORDER_NOT_FOUND", "ChallengeOrder was not found");
      }
      if (order.final_amount === "0.00000000") {
        throw commerceError("CHALLENGE_ORDER_NOT_PAYABLE", "Zero-dollar order needs no Payment");
      }
      if (order.status !== "CREATED" && order.status !== "COMPLETED") {
        throw commerceError("CHALLENGE_ORDER_STATE_INVALID", "ChallengeOrder cannot be fulfilled");
      }
      if (order.status === "CREATED") {
        const completed = await transaction.query(
          `UPDATE challenge_orders
              SET status = 'COMPLETED', completed_at = $2, updated_at = $2, version = version + 1
            WHERE id = $1 AND status = 'CREATED'`,
          [input.orderId, input.fulfilledAt],
        );
        if (completed.rowCount !== 1) {
          throw commerceError("RESOURCE_VERSION_CONFLICT", "ChallengeOrder state changed");
        }
      }
      const snapshot = validateStoredProductSnapshot(order.product_snapshot);
      const challenge = await input.createChallenge(
        challengeCreationTransactionForDatabaseTransaction(transaction),
        challengeSpec(order.id, order.user_id, snapshot),
      );
      return Object.freeze({ orderId: input.orderId, status: "COMPLETED", challenge });
    });
  }
}
