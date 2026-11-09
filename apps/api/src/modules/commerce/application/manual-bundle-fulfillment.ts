import { randomUUID } from "node:crypto";
import { withTransaction, type DatabaseClient, type QueryResultRow } from "@propfirm/database";
import { recordAdminAuditEvent } from "../../../platform/audit/index.js";
import { commerceError } from "../domain/index.js";
import { DrizzleChallengeInventory } from "../infrastructure/drizzle-challenge-inventory.js";
import { assertStandalonePurchaseAllowed } from "../infrastructure/standalone-sale-gate.js";
import type { FulfillPaidChallengeOrderUseCase } from "./fulfill-paid-challenge-order.js";

interface ManualReviewAuthority extends QueryResultRow {
  readonly payment_id: string;
  readonly payment_status: string;
  readonly checkout_id: string;
  readonly checkout_status: string;
  readonly checkout_kind: string;
  readonly user_id: string;
  readonly inventory_reservation_id: string | null;
}

interface InventoryLineRow extends QueryResultRow {
  readonly model_id: string;
  readonly account_size: string;
  readonly quantity: number;
}

export class ManualBundleFulfillmentUseCase {
  constructor(
    private readonly database: DatabaseClient,
    private readonly fulfillment: FulfillPaidChallengeOrderUseCase,
  ) {}

  async execute(input: {
    readonly publicPaymentId: string;
    readonly adminId: string;
    readonly reason: string;
    readonly allocatedAt: Date;
  }) {
    // S7-R1: refused before the inventory reservation or any other write once rolling billing owns the system.
    await assertStandalonePurchaseAllowed(this.database);
    const selected = await this.database.query<ManualReviewAuthority>(
      `SELECT payment.id AS payment_id,payment.status AS payment_status,
              checkout.id AS checkout_id,checkout.status AS checkout_status,
              checkout.checkout_kind,checkout.user_id,checkout.inventory_reservation_id
         FROM payments payment
         JOIN challenge_checkouts checkout ON checkout.id=payment.challenge_checkout_id
        WHERE payment.public_payment_id=$1 AND payment.purpose='CHALLENGE_PURCHASE'`,
      [input.publicPaymentId],
    );
    const authority = selected.rows[0];
    if (authority === undefined) {
      throw commerceError("PAYMENT_NOT_FOUND", "Challenge purchase payment was not found");
    }
    if (authority.checkout_kind !== "BUNDLE") {
      throw commerceError(
        "MANUAL_INVENTORY_REVIEW_INVALID",
        "Manual inventory allocation applies only to bundle checkout",
      );
    }
    if (authority.checkout_status === "COMPLETED" && authority.payment_status === "CONFIRMED") {
      return this.fulfillment.execute(authority.checkout_id, authority.payment_id);
    }
    if (
      authority.checkout_status === "AWAITING_PAYMENT" &&
      authority.payment_status === "CONFIRMED" &&
      authority.inventory_reservation_id !== null
    ) {
      return this.fulfillment.execute(authority.checkout_id, authority.payment_id);
    }
    if (
      authority.checkout_status !== "MANUAL_REVIEW" ||
      authority.payment_status !== "MANUAL_REVIEW"
    ) {
      throw commerceError(
        "MANUAL_INVENTORY_REVIEW_INVALID",
        "Payment and checkout are not awaiting manual inventory allocation",
      );
    }
    const lines = await this.database.query<InventoryLineRow>(
      `SELECT product.model_id,item.product_snapshot->>'accountSize' AS account_size,
              SUM(item.quantity)::int AS quantity
         FROM challenge_checkout_items item
         JOIN challenge_products product ON product.id=item.challenge_product_id
        WHERE item.checkout_id=$1
        GROUP BY product.model_id,item.product_snapshot->>'accountSize'
        ORDER BY product.model_id,item.product_snapshot->>'accountSize'`,
      [authority.checkout_id],
    );
    if (lines.rows.length === 0 || lines.rows.some((line) => line.model_id === null)) {
      throw commerceError(
        "MANUAL_INVENTORY_REVIEW_INVALID",
        "Bundle inventory lineage is incomplete",
      );
    }
    const inventory = new DrizzleChallengeInventory(this.database);
    const reservation = await inventory.reserve({
      userId: authority.user_id,
      idempotencyKey: `manual-review:${authority.checkout_id}`,
      lines: lines.rows.map((line) => ({
        modelId: line.model_id,
        accountSize: line.account_size,
        quantity: line.quantity,
      })),
      reservedAt: input.allocatedAt,
    });
    await withTransaction(this.database.pool, async (transaction) => {
      await transaction.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
        authority.checkout_id,
      ]);
      const locked = await transaction.query<ManualReviewAuthority>(
        `SELECT payment.id AS payment_id,payment.status AS payment_status,
                checkout.id AS checkout_id,checkout.status AS checkout_status,
                checkout.checkout_kind,checkout.user_id,checkout.inventory_reservation_id
           FROM payments payment
           JOIN challenge_checkouts checkout ON checkout.id=payment.challenge_checkout_id
          WHERE payment.id=$1 FOR UPDATE OF payment,checkout`,
        [authority.payment_id],
      );
      const current = locked.rows[0];
      if (current === undefined) throw commerceError("PAYMENT_NOT_FOUND", "Payment was not found");
      if (
        current.checkout_status === "AWAITING_PAYMENT" &&
        current.payment_status === "CONFIRMED" &&
        current.inventory_reservation_id === reservation.reservationId
      ) {
        return;
      }
      if (
        current.checkout_status !== "MANUAL_REVIEW" ||
        current.payment_status !== "MANUAL_REVIEW"
      ) {
        throw commerceError(
          "MANUAL_INVENTORY_REVIEW_CONFLICT",
          "Manual review state changed concurrently",
        );
      }
      await transaction.query(
        `UPDATE challenge_checkouts
            SET inventory_reservation_id=$2,status='AWAITING_PAYMENT',updated_at=$3,
                version=version+1
          WHERE id=$1 AND status='MANUAL_REVIEW'`,
        [authority.checkout_id, reservation.reservationId, input.allocatedAt],
      );
      await transaction.query(
        `UPDATE challenge_orders SET status='AWAITING_PAYMENT',updated_at=$2,version=version+1
          WHERE checkout_id=$1 AND status='MANUAL_REVIEW'`,
        [authority.checkout_id, input.allocatedAt],
      );
      await transaction.query(
        `UPDATE payments SET status='CONFIRMED',updated_at=$2,version=version+1
          WHERE id=$1 AND status='MANUAL_REVIEW'`,
        [authority.payment_id, input.allocatedAt],
      );
      await transaction.query(
        `INSERT INTO rule_audit_history
           (id,admin_id,target_entity,attribute_name,old_value,new_value,reason,
            effective_timestamp,affected_scope,rule_version,created_at)
         VALUES ($1,$2,$3,'manual_inventory_allocation',$4::jsonb,$5::jsonb,$6,$7,
                 'SPECIFIC_ACCOUNTS',1,$7)`,
        [
          randomUUID(),
          input.adminId,
          `challenge_checkout:${authority.checkout_id}`,
          JSON.stringify({
            status: "MANUAL_REVIEW",
            inventoryReservationId: authority.inventory_reservation_id,
          }),
          JSON.stringify({
            status: "AWAITING_PAYMENT",
            inventoryReservationId: reservation.reservationId,
            expiresAt: reservation.expiresAt.toISOString(),
          }),
          input.reason,
          input.allocatedAt,
        ],
      );
      await transaction.query(
        `INSERT INTO outbox_messages
           (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,
            published_at,attempt_count)
         VALUES ($1,'ChallengeBundleManualInventoryAllocated','ChallengeCheckout',$2,$3::jsonb,
                 $4,$4,NULL,0)`,
        [
          randomUUID(),
          authority.checkout_id,
          JSON.stringify({
            checkoutId: authority.checkout_id,
            paymentId: authority.payment_id,
            inventoryReservationId: reservation.reservationId,
            adminId: input.adminId,
            reason: input.reason,
            allocatedAt: input.allocatedAt.toISOString(),
          }),
          input.allocatedAt,
        ],
      );
      await recordAdminAuditEvent(transaction, {
        targetId: input.publicPaymentId,
        before: {
          status: "MANUAL_REVIEW",
          inventoryReservationId: authority.inventory_reservation_id,
        },
        after: {
          status: "AWAITING_PAYMENT",
          inventoryReservationId: reservation.reservationId,
          reason: input.reason,
        },
      });
    });
    return this.fulfillment.execute(authority.checkout_id, authority.payment_id);
  }
}
