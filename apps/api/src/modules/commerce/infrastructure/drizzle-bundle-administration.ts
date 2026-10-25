import type { DatabaseClient, QueryResultRow } from "@propfirm/database";
import { challengeModelDisplayName } from "@propfirm/shared/challenge-products";

interface BundleRow extends QueryResultRow {
  readonly id: string;
  readonly public_order_id: string;
  readonly user_id: string;
  readonly checkout_id: string;
  readonly checkout_status: string;
  readonly order_status: string;
  readonly final_amount: string;
  readonly quantity: number;
  readonly created_at: Date;
  readonly completed_at: Date | null;
  readonly public_payment_id: string | null;
  readonly payment_status: string | null;
  readonly reservation_id: string | null;
  readonly reservation_expires_at: Date | null;
}
interface BundleItemRow extends QueryResultRow {
  readonly order_id: string;
  readonly item_index: number;
  readonly challenge_product_id: string;
  readonly model_name: string | null;
  readonly account_size: string;
  readonly unit_final_amount: string;
  readonly status: string;
  readonly challenge_id: string | null;
}

export class DrizzleBundleAdministration {
  constructor(private readonly database: DatabaseClient) {}

  async list() {
    const orders = await this.database.query<BundleRow>(
      `SELECT orders.id,orders.public_order_id,orders.user_id,orders.checkout_id,
              checkout.status AS checkout_status,orders.status AS order_status,
              orders.final_amount::text,checkout.quantity,orders.created_at,orders.completed_at,
              payment.public_payment_id,payment.status AS payment_status,
              reservation.id AS reservation_id,reservation.expires_at AS reservation_expires_at
         FROM challenge_orders orders
         JOIN challenge_checkouts checkout ON checkout.id=orders.checkout_id
         LEFT JOIN LATERAL (
           SELECT public_payment_id,status FROM payments
            WHERE challenge_checkout_id=checkout.id AND purpose='CHALLENGE_PURCHASE'
            ORDER BY created_at DESC LIMIT 1
         ) payment ON true
         LEFT JOIN challenge_inventory_reservations reservation
           ON reservation.id=checkout.inventory_reservation_id
        WHERE checkout.checkout_kind='BUNDLE'
        ORDER BY orders.created_at DESC LIMIT 500`,
      [],
    );
    const items =
      orders.rows.length === 0
        ? { rows: [] as BundleItemRow[] }
        : await this.database.query<BundleItemRow>(
            `SELECT item.order_id,item.item_index,item.challenge_product_id,
                model.model_name,item.product_snapshot->>'accountSize' AS account_size,
                item.unit_final_amount::text,item.status,challenge.id AS challenge_id
           FROM challenge_order_items item
           LEFT JOIN challenge_products product ON product.id=item.challenge_product_id
           LEFT JOIN challenge_models model ON model.id=product.model_id
           LEFT JOIN challenges challenge ON challenge.challenge_order_item_id=item.id
          WHERE item.order_id=ANY($1::uuid[]) ORDER BY item.order_id,item.item_index`,
            [orders.rows.map((order) => order.id)],
          );
    return Object.freeze(
      orders.rows.map((row) =>
        Object.freeze({
          id: row.id,
          publicOrderId: row.public_order_id,
          userId: row.user_id,
          checkoutId: row.checkout_id,
          checkoutStatus: row.checkout_status,
          status: row.order_status,
          finalAmount: row.final_amount,
          quantity: row.quantity,
          createdAt: row.created_at.toISOString(),
          completedAt: row.completed_at?.toISOString() ?? null,
          publicPaymentId: row.public_payment_id,
          paymentStatus: row.payment_status,
          reservationId: row.reservation_id,
          reservationExpiresAt: row.reservation_expires_at?.toISOString() ?? null,
          items: Object.freeze(
            items.rows
              .filter((item) => item.order_id === row.id)
              .map((item) =>
                Object.freeze({
                  index: item.item_index,
                  challengeProductId: item.challenge_product_id,
                  modelName: challengeModelDisplayName(item.model_name),
                  accountSize: item.account_size,
                  unitFinalAmount: item.unit_final_amount,
                  status: item.status,
                  challengeId: item.challenge_id,
                }),
              ),
          ),
        }),
      ),
    );
  }
}
