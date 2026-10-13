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
  readonly billing_kind: "WEEKLY" | "ONE_TIME";
  readonly id: string;
  readonly product_version: number;
  readonly challenge_type: "ONE_STEP" | "TWO_STEP" | "THREE_STEP";
  readonly account_size: string;
  readonly base_price: string;
  readonly currency: "USD";
  readonly status: "ACTIVE";
  readonly challenge_model_id: string;
  readonly model_code: string;
  readonly model_number: number;
  readonly model_name: string;
  readonly model_rule_version_id: string;
}

interface InventoryWindowRow extends QueryResultRow {
  readonly model_id: string;
  readonly account_size: string;
  readonly mode: "LIMITED" | "UNLIMITED";
  readonly overlap_mode: "ADDITIVE" | "EXCLUSIVE";
  readonly priority_rank: number | null;
  readonly allocated_quantity: number | null;
  readonly sold_quantity: number;
  readonly reserved_quantity: number;
  readonly reservation_duration_minutes: number;
  readonly low_stock_threshold_percent: string;
}

type ProductInventory = CommerceProductRecord["inventory"];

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
  readonly checkout_kind: "SINGLE" | "BUNDLE";
  readonly reservation_expires_at: Date | null;
}

function product(row: ProductRow, inventory: ProductInventory): CommerceProductRecord {
  return Object.freeze({
    id: row.id,
    productVersion: row.product_version,
    challengeType: row.challenge_type,
    accountSize: row.account_size,
    basePrice: row.base_price,
    currency: row.currency,
    status: row.status,
    challengeModelId: row.challenge_model_id,
    modelId: row.model_code,
    modelNumber: row.model_number,
    modelName: row.model_name,
    modelRuleVersionId: row.model_rule_version_id,
    inventory,
  });
}

const unavailableInventory: ProductInventory = Object.freeze({
  mode: "UNAVAILABLE",
  availableQuantity: 0,
  lowStock: false,
  soldOut: true,
  reservationDurationMinutes: null,
});

function inventoryForProduct(
  productRow: ProductRow,
  rows: readonly InventoryWindowRow[],
): ProductInventory {
  const matching = rows.filter(
    (row) =>
      row.model_id === productRow.challenge_model_id &&
      Number(row.account_size) === Number(productRow.account_size),
  );
  const exclusives = matching.filter((row) => row.overlap_mode === "EXCLUSIVE");
  let selected: readonly InventoryWindowRow[];
  if (exclusives.length > 0) {
    const priorities = exclusives.map((row) => row.priority_rank ?? Number.MAX_SAFE_INTEGER);
    const winning = Math.min(...priorities);
    selected = exclusives.filter((row) => row.priority_rank === winning);
    if (selected.length !== 1) {
      return Object.freeze({
        mode: "CONFIGURATION_ERROR",
        availableQuantity: 0,
        lowStock: false,
        soldOut: true,
        reservationDurationMinutes: null,
      });
    }
  } else {
    selected = matching.filter((row) => row.overlap_mode === "ADDITIVE");
  }
  if (selected.length === 0) return unavailableInventory;
  const reservationDurationMinutes = Math.min(
    ...selected.map((row) => row.reservation_duration_minutes),
  );
  if (selected.some((row) => row.mode === "UNLIMITED")) {
    return Object.freeze({
      mode: "UNLIMITED",
      availableQuantity: null,
      lowStock: false,
      soldOut: false,
      reservationDurationMinutes,
    });
  }
  const allocated = selected.reduce((sum, row) => sum + (row.allocated_quantity ?? 0), 0);
  const available = selected.reduce(
    (sum, row) => sum + (row.allocated_quantity ?? 0) - row.sold_quantity - row.reserved_quantity,
    0,
  );
  const lowStockThreshold = Math.max(
    ...selected.map((row) => Number(row.low_stock_threshold_percent)),
  );
  return Object.freeze({
    mode: "LIMITED",
    availableQuantity: available,
    lowStock: available > 0 && allocated > 0 && (available / allocated) * 100 <= lowStockThreshold,
    soldOut: available === 0,
    reservationDurationMinutes,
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
    checkoutKind: row.checkout_kind,
    reservationExpiresAt: row.reservation_expires_at?.toISOString() ?? null,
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
      `SELECT products.id,products.billing_kind,products.product_version,products.challenge_type,
              products.account_size::text,products.base_price::text,products.currency,
              products.status,models.id AS challenge_model_id,models.model_code,
              models.model_number,models.model_name,
              versions.id AS model_rule_version_id
         FROM challenge_products products
         JOIN challenge_models models ON models.id=products.model_id AND models.status='ACTIVE' AND models.model_code='PIPZORA_ONE_STEP' AND models.challenge_type='ONE_STEP'
         JOIN challenge_model_rule_versions versions
           ON versions.model_id=models.id AND versions.status='ACTIVE'
          AND versions.effective_at <= clock_timestamp()
        WHERE products.status='ACTIVE' AND products.billing_kind='WEEKLY'
        ORDER BY models.model_number,products.account_size`,
      [],
    );
    const inventory = await this.activeInventoryWindows();
    return Object.freeze(
      result.rows.map((row) =>
        product(
          row,
          row.billing_kind === "WEEKLY"
            ? Object.freeze({
                mode: "UNLIMITED",
                availableQuantity: null,
                lowStock: false,
                soldOut: false,
                reservationDurationMinutes: null,
              })
            : inventoryForProduct(row, inventory),
        ),
      ),
    );
  }

  async getProduct(productId: string): Promise<CommerceProductRecord> {
    const result = await this.database.query<ProductRow>(
      `SELECT products.id,products.billing_kind,products.product_version,products.challenge_type,
              products.account_size::text,products.base_price::text,products.currency,
              products.status,models.id AS challenge_model_id,models.model_code,
              models.model_number,models.model_name,
              versions.id AS model_rule_version_id
         FROM challenge_products products
         JOIN challenge_models models ON models.id=products.model_id AND models.status='ACTIVE' AND models.model_code='PIPZORA_ONE_STEP' AND models.challenge_type='ONE_STEP'
         JOIN challenge_model_rule_versions versions
           ON versions.model_id=models.id AND versions.status='ACTIVE'
          AND versions.effective_at <= clock_timestamp()
        WHERE products.id=$1 AND products.status='ACTIVE' AND products.billing_kind='WEEKLY'`,
      [productId],
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw commerceError("CHALLENGE_PRODUCT_NOT_FOUND", "Challenge product was not found");
    }
    const inventory = await this.activeInventoryWindows();
    return product(
      row,
      row.billing_kind === "WEEKLY"
        ? Object.freeze({
            mode: "UNLIMITED",
            availableQuantity: null,
            lowStock: false,
            soldOut: false,
            reservationDurationMinutes: null,
          })
        : inventoryForProduct(row, inventory),
    );
  }

  private async activeInventoryWindows(): Promise<readonly InventoryWindowRow[]> {
    const result = await this.database.query<InventoryWindowRow>(
      `SELECT model_id,account_size::text,mode,overlap_mode,priority_rank,allocated_quantity,
              sold_quantity,reserved_quantity,reservation_duration_minutes,
              low_stock_threshold_percent::text
         FROM challenge_inventory_windows
        WHERE status IN ('ACTIVE','SOLD_OUT') AND visibility='DISPLAYED'
          AND start_at <= clock_timestamp() AND (end_at IS NULL OR end_at > clock_timestamp())
        ORDER BY model_id,account_size,priority_rank NULLS LAST,start_at,id`,
      [],
    );
    return result.rows;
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
              orders.currency,checkout.quantity,orders.created_at,orders.completed_at,
              checkout.checkout_kind,reservation.expires_at AS reservation_expires_at
         FROM challenge_orders orders
         JOIN challenge_checkouts checkout ON checkout.id=orders.checkout_id
         LEFT JOIN challenge_inventory_reservations reservation ON reservation.id=checkout.inventory_reservation_id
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
              orders.currency,checkout.quantity,orders.created_at,orders.completed_at,
              checkout.checkout_kind,reservation.expires_at AS reservation_expires_at
         FROM challenge_orders orders
         JOIN challenge_checkouts checkout ON checkout.id=orders.checkout_id
         LEFT JOIN challenge_inventory_reservations reservation ON reservation.id=checkout.inventory_reservation_id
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
