import type { DatabaseClient, QueryResultRow } from "@propfirm/database";
import type {
  CommerceOrderRecord,
  CommerceProductRecord,
  CommerceReadPort,
} from "../application/index.js";
import {
  assertCouponApplicable,
  calculateCouponPricing,
  commerceError,
  normalizePromotionCode,
} from "../domain/index.js";

interface ProductRow extends QueryResultRow {
  readonly id: string;
  readonly product_version: number;
  readonly challenge_type: "ONE_STEP" | "TWO_STEP" | "THREE_STEP";
  readonly account_size: string;
  readonly base_price: string;
  readonly currency: "USD";
  readonly status: "ACTIVE";
}

interface CouponRow extends QueryResultRow {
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
}

interface OrderRow extends QueryResultRow {
  readonly id: string;
  readonly public_order_id: string;
  readonly checkout_id: string;
  readonly public_checkout_id: string;
  readonly challenge_product_id: string;
  readonly status: string;
  readonly base_amount: string;
  readonly discount_amount: string;
  readonly final_amount: string;
  readonly currency: "USD";
  readonly quantity: number;
  readonly created_at: Date;
  readonly completed_at: Date | null;
}

function product(row: ProductRow): CommerceProductRecord {
  return Object.freeze({
    id: row.id,
    productVersion: row.product_version,
    challengeType: row.challenge_type,
    accountSize: row.account_size,
    basePrice: row.base_price,
    currency: row.currency,
    status: row.status,
  });
}

function order(row: OrderRow): CommerceOrderRecord {
  return Object.freeze({
    id: row.id,
    publicOrderId: row.public_order_id,
    checkoutId: row.checkout_id,
    publicCheckoutId: row.public_checkout_id,
    challengeProductId: row.challenge_product_id,
    status: row.status,
    baseAmount: row.base_amount,
    discountAmount: row.discount_amount,
    finalAmount: row.final_amount,
    currency: row.currency,
    quantity: row.quantity,
    createdAt: row.created_at.toISOString(),
    completedAt: row.completed_at?.toISOString() ?? null,
  });
}

function bigintValue(value: string | bigint): bigint {
  return typeof value === "bigint" ? value : BigInt(value);
}

export class DrizzleCommerceReadPersistence implements CommerceReadPort {
  constructor(private readonly database: DatabaseClient) {}

  async listProducts(): Promise<readonly CommerceProductRecord[]> {
    const result = await this.database.query<ProductRow>(
      `SELECT id,product_version,challenge_type,account_size::text,base_price::text,currency,status
         FROM challenge_products WHERE status='ACTIVE'
        ORDER BY challenge_type,account_size,product_version DESC`,
      [],
    );
    return Object.freeze(result.rows.map(product));
  }

  async getProduct(productId: string): Promise<CommerceProductRecord> {
    const result = await this.database.query<ProductRow>(
      `SELECT id,product_version,challenge_type,account_size::text,base_price::text,currency,status
         FROM challenge_products WHERE id=$1 AND status='ACTIVE'`,
      [productId],
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw commerceError("CHALLENGE_PRODUCT_NOT_FOUND", "Challenge product was not found");
    }
    return product(row);
  }

  async validateCoupon(input: {
    readonly userId: string;
    readonly productId: string;
    readonly couponCode: string;
    readonly evaluatedAt: Date;
  }) {
    const selectedProduct = await this.getProduct(input.productId);
    const normalized = normalizePromotionCode(input.couponCode);
    const result = await this.database.query<CouponRow>(
      `SELECT id,code_normalized,discount_type,discount_value::text,
              minimum_purchase_amount::text,active,starts_at,expires_at,
              global_usage_limit,usage_count,reuse_policy
         FROM coupons WHERE code_normalized=$1`,
      [normalized],
    );
    const coupon = result.rows[0];
    if (coupon === undefined) throw commerceError("COUPON_NOT_FOUND", "Coupon was not found");
    const [types, sizes, prior] = await Promise.all([
      this.database.query<{ value: string } & QueryResultRow>(
        "SELECT challenge_type AS value FROM coupon_challenge_types WHERE coupon_id=$1",
        [coupon.id],
      ),
      this.database.query<{ value: string } & QueryResultRow>(
        "SELECT account_size::text AS value FROM coupon_account_sizes WHERE coupon_id=$1",
        [coupon.id],
      ),
      this.database.query<{ exists: boolean } & QueryResultRow>(
        "SELECT EXISTS (SELECT 1 FROM coupon_redemptions WHERE coupon_id=$1 AND user_id=$2) AS exists",
        [coupon.id, input.userId],
      ),
    ]);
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
      challengeType: selectedProduct.challengeType,
      accountSize: selectedProduct.accountSize,
      baseAmount: selectedProduct.basePrice,
      alreadyRedeemedByUser: prior.rows[0]?.exists ?? false,
      evaluatedAt: input.evaluatedAt,
    });
    const pricing = calculateCouponPricing(
      selectedProduct.basePrice,
      coupon.discount_type,
      coupon.discount_value,
    );
    return Object.freeze({ valid: true, code: normalized, ...pricing });
  }

  async validateAffiliate(input: { readonly productId: string; readonly affiliateCode: string }) {
    await this.getProduct(input.productId);
    const normalized = normalizePromotionCode(input.affiliateCode);
    const result = await this.database.query<
      { code_status: string; profile_status: string } & QueryResultRow
    >(
      `SELECT code.status AS code_status,profile.status AS profile_status
         FROM affiliate_codes code
         JOIN affiliate_profiles profile ON profile.id=code.affiliate_id
        WHERE code.code_normalized=$1`,
      [normalized],
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw commerceError("AFFILIATE_CODE_NOT_FOUND", "Affiliate code was not found");
    }
    if (row.code_status !== "ACTIVE" || row.profile_status !== "ACTIVE") {
      throw commerceError("AFFILIATE_CODE_INACTIVE", "Affiliate code is inactive");
    }
    return Object.freeze({ valid: true, code: normalized });
  }

  async listOrders(input: {
    readonly userId: string;
    readonly status?: string;
    readonly from?: Date;
    readonly to?: Date;
  }): Promise<readonly CommerceOrderRecord[]> {
    const result = await this.database.query<OrderRow>(
      `SELECT orders.id,orders.public_order_id,orders.checkout_id,
              checkout.public_checkout_id,orders.challenge_product_id,orders.status,
              orders.base_amount::text,orders.discount_amount::text,orders.final_amount::text,
              orders.currency,checkout.quantity,orders.created_at,orders.completed_at
         FROM challenge_orders orders
         JOIN challenge_checkouts checkout ON checkout.id=orders.checkout_id
        WHERE orders.user_id=$1
          AND ($2::text IS NULL OR orders.status=$2)
          AND ($3::timestamptz IS NULL OR orders.created_at >= $3)
          AND ($4::timestamptz IS NULL OR orders.created_at < $4)
        ORDER BY orders.created_at DESC,orders.id`,
      [input.userId, input.status ?? null, input.from ?? null, input.to ?? null],
    );
    return Object.freeze(result.rows.map(order));
  }

  async getOrder(userId: string, orderId: string): Promise<CommerceOrderRecord> {
    const result = await this.database.query<OrderRow>(
      `SELECT orders.id,orders.public_order_id,orders.checkout_id,
              checkout.public_checkout_id,orders.challenge_product_id,orders.status,
              orders.base_amount::text,orders.discount_amount::text,orders.final_amount::text,
              orders.currency,checkout.quantity,orders.created_at,orders.completed_at
         FROM challenge_orders orders
         JOIN challenge_checkouts checkout ON checkout.id=orders.checkout_id
        WHERE orders.user_id=$1 AND (orders.id::text=$2 OR orders.public_order_id=$2)`,
      [userId, orderId],
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw commerceError("CHALLENGE_ORDER_NOT_FOUND", "Challenge order was not found");
    }
    return order(row);
  }
}
