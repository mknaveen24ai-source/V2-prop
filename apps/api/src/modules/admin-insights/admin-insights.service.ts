import { Inject, Injectable } from "@nestjs/common";
import type { QueryResultRow } from "@propfirm/database";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";

interface OverviewRow extends QueryResultRow {
  registered_traders: string;
  active_traders: string;
  active_challenges: string;
  active_funded: string;
  pending_challenge_reviews: string;
  kyc_queue: string;
  funded_activation_pending: string;
  payout_queue: string;
  manual_payment_reviews: string;
  payment_exceptions: string;
  active_reservations: string;
  expired_reservations_pending_release: string;
  inventory_sold_out: string;
  inventory_low_stock: string;
  outbox_pending: string;
  outbox_retrying: string;
  breaches_today: string;
  paid_orders: string;
  gross_settled_sales: string;
  payout_requested_gross: string;
  payout_paid_net: string;
}

interface ModelRow extends QueryResultRow {
  id: string;
  model_code: string;
  model_name: string;
  challenge_type: string;
  status: string;
  account_size: string;
  purchases: string;
  revenue: string;
  active: string;
  pending: string;
  passed: string;
  failed: string;
  expired: string;
  funded: string;
}

@Injectable()
export class AdminInsightsService {
  constructor(@Inject(RuntimeClients) private readonly clients: RuntimeClients) {}

  async overview() {
    const result = await this.clients.database.query<OverviewRow>(
      `SELECT
        (SELECT COUNT(*) FROM users)::text AS registered_traders,
        (SELECT COUNT(DISTINCT user_id) FROM trading_accounts WHERE status='ACTIVE')::text AS active_traders,
        (SELECT COUNT(*) FROM challenges WHERE status='ACTIVE')::text AS active_challenges,
        (SELECT COUNT(*) FROM funded_accounts WHERE status='ACTIVE')::text AS active_funded,
        (SELECT COUNT(*) FROM challenge_phase_attempts WHERE status='PENDING_ADMIN_REVIEW')::text AS pending_challenge_reviews,
        (SELECT COUNT(*) FROM kyc_cases WHERE status IN ('SUBMITTED','UNDER_REVIEW'))::text AS kyc_queue,
        (SELECT COUNT(*) FROM funded_accounts WHERE status IN ('PENDING_ACTIVATION','FUNDED_ACTIVATION_PENDING'))::text AS funded_activation_pending,
        (SELECT COUNT(*) FROM payout_requests WHERE status IN ('REQUESTED','UNDER_REVIEW','APPROVED','PROCESSING'))::text AS payout_queue,
        (SELECT COUNT(*) FROM payments WHERE status IN ('MISMATCH_REVIEW','MANUAL_REVIEW'))::text AS manual_payment_reviews,
        (SELECT COUNT(*) FROM payments WHERE status IN ('FAILED','EXPIRED'))::text AS payment_exceptions,
        (SELECT COUNT(*) FROM challenge_inventory_reservations WHERE status='ACTIVE' AND expires_at>CURRENT_TIMESTAMP)::text AS active_reservations,
        (SELECT COUNT(*) FROM challenge_inventory_reservations WHERE status='ACTIVE' AND expires_at<=CURRENT_TIMESTAMP)::text AS expired_reservations_pending_release,
        (SELECT COUNT(*) FROM challenge_inventory_windows WHERE status='SOLD_OUT')::text AS inventory_sold_out,
        (SELECT COUNT(*) FROM challenge_inventory_windows WHERE status='ACTIVE' AND mode='LIMITED' AND allocated_quantity>0
          AND allocated_quantity-sold_quantity-reserved_quantity>0
          AND (allocated_quantity-sold_quantity-reserved_quantity)*100 <= allocated_quantity*low_stock_threshold_percent)::text AS inventory_low_stock,
        (SELECT COUNT(*) FROM outbox_messages WHERE published_at IS NULL)::text AS outbox_pending,
        (SELECT COUNT(*) FROM outbox_messages WHERE published_at IS NULL AND attempt_count>0)::text AS outbox_retrying,
        (SELECT COUNT(*) FROM risk_breaches WHERE detected_at >= date_trunc('day',CURRENT_TIMESTAMP AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')::text AS breaches_today,
        (SELECT COUNT(*) FROM challenge_orders o JOIN payments p ON p.challenge_checkout_id=o.checkout_id AND p.purpose='CHALLENGE_PURCHASE'
          WHERE o.status='COMPLETED' AND p.status='CONFIRMED')::text AS paid_orders,
        (SELECT COALESCE(SUM(o.final_amount),0)::text FROM challenge_orders o JOIN payments p ON p.challenge_checkout_id=o.checkout_id AND p.purpose='CHALLENGE_PURCHASE'
          WHERE o.status='COMPLETED' AND p.status='CONFIRMED') AS gross_settled_sales,
        (SELECT COALESCE(SUM(requested_gross_amount),0)::text FROM payout_requests) AS payout_requested_gross,
        (SELECT COALESCE(SUM(trader_net_amount),0)::text FROM payout_requests WHERE status='PAID') AS payout_paid_net`,
      [],
    );
    const row = result.rows[0];
    if (row === undefined) throw new Error("ADMIN_INSIGHTS_UNAVAILABLE");
    return Object.freeze({
      generatedAt: new Date().toISOString(),
      definitions: Object.freeze({
        activeTraders: "Distinct traders with an ACTIVE trading account",
        paidOrders: "Completed challenge orders with a confirmed challenge payment",
        grossSettledSales:
          "USD final amount of completed challenge orders with a confirmed payment",
        payoutRequestedGross:
          "USD gross amount across all payout requests, including incomplete requests",
        payoutPaidNet: "USD trader net amount of PAID payout requests",
        outboxRetrying:
          "Unpublished outbox messages with at least one attempt; retrying is a subset of pending",
        breachesToday: "Risk breaches detected since 00:00 UTC",
      }),
      counts: Object.freeze({
        registeredTraders: Number(row.registered_traders),
        activeTraders: Number(row.active_traders),
        activeChallenges: Number(row.active_challenges),
        activeFunded: Number(row.active_funded),
        pendingChallengeReviews: Number(row.pending_challenge_reviews),
        kycQueue: Number(row.kyc_queue),
        fundedActivationPending: Number(row.funded_activation_pending),
        payoutQueue: Number(row.payout_queue),
        manualPaymentReviews: Number(row.manual_payment_reviews),
        paymentExceptions: Number(row.payment_exceptions),
        activeReservations: Number(row.active_reservations),
        expiredReservationsPendingRelease: Number(row.expired_reservations_pending_release),
        inventorySoldOut: Number(row.inventory_sold_out),
        inventoryLowStock: Number(row.inventory_low_stock),
        outboxPending: Number(row.outbox_pending),
        outboxRetrying: Number(row.outbox_retrying),
        breachesToday: Number(row.breaches_today),
        paidOrders: Number(row.paid_orders),
      }),
      money: Object.freeze({
        currency: "USD",
        grossSettledSales: row.gross_settled_sales,
        payoutRequestedGross: row.payout_requested_gross,
        payoutPaidNet: row.payout_paid_net,
      }),
    });
  }

  async models() {
    const result = await this.clients.database.query<ModelRow>(
      `WITH purchases AS (
         SELECT product.model_id,product.account_size,
                COUNT(*)::text AS purchases,COALESCE(SUM(item.unit_final_amount),0)::text AS revenue
           FROM challenge_order_items item
           JOIN challenge_orders orders ON orders.id=item.order_id AND orders.status='COMPLETED'
           JOIN payments payment ON payment.challenge_checkout_id=orders.checkout_id
             AND payment.purpose='CHALLENGE_PURCHASE' AND payment.status='CONFIRMED'
           JOIN challenge_products product ON product.id=item.challenge_product_id
          WHERE item.status='FULFILLED'
          GROUP BY product.model_id,product.account_size
       ), challenge_counts AS (
         SELECT challenge_model_id AS model_id,original_account_size AS account_size,
                COUNT(*) FILTER (WHERE status='ACTIVE')::text AS active,
                COUNT(*) FILTER (WHERE status='PENDING_ACTIVATION')::text AS pending,
                COUNT(*) FILTER (WHERE status='PASSED')::text AS passed,
                COUNT(*) FILTER (WHERE status='FAILED')::text AS failed,
                COUNT(*) FILTER (WHERE status='EXPIRED')::text AS expired
           FROM challenges WHERE challenge_model_id IS NOT NULL
          GROUP BY challenge_model_id,original_account_size
       ), funded_counts AS (
         SELECT challenge.challenge_model_id AS model_id,challenge.original_account_size AS account_size,
                COUNT(*)::text AS funded
           FROM funded_accounts funded JOIN challenges challenge ON challenge.id=funded.source_challenge_id
          WHERE challenge.challenge_model_id IS NOT NULL
          GROUP BY challenge.challenge_model_id,challenge.original_account_size
       )
       SELECT model.id,model.model_code,model.model_name,model.challenge_type,model.status,
              size.account_size::text,
              COALESCE(purchases.purchases,'0') AS purchases,COALESCE(purchases.revenue,'0') AS revenue,
              COALESCE(challenge_counts.active,'0') AS active,COALESCE(challenge_counts.pending,'0') AS pending,
              COALESCE(challenge_counts.passed,'0') AS passed,COALESCE(challenge_counts.failed,'0') AS failed,
              COALESCE(challenge_counts.expired,'0') AS expired,COALESCE(funded_counts.funded,'0') AS funded
         FROM challenge_models model
         CROSS JOIN (VALUES (5000::numeric),(10000::numeric)) AS size(account_size)
         LEFT JOIN purchases ON purchases.model_id=model.id AND purchases.account_size=size.account_size
         LEFT JOIN challenge_counts ON challenge_counts.model_id=model.id AND challenge_counts.account_size=size.account_size
         LEFT JOIN funded_counts ON funded_counts.model_id=model.id AND funded_counts.account_size=size.account_size
        ORDER BY model.model_number,size.account_size`,
      [],
    );
    return Object.freeze({
      generatedAt: new Date().toISOString(),
      definitions: Object.freeze({
        purchases: "Fulfilled order items in completed challenge orders with confirmed payment",
        revenue:
          "USD sum of fulfilled order item final amounts in completed challenge orders with confirmed payment",
        passed: "Challenges currently in PASSED state; historical phase passes are not included",
        failed:
          "Challenges currently in FAILED state; open cohorts are excluded from the pass denominator",
        passRate: "Passed / (passed + failed); expired and open challenges excluded",
      }),
      items: Object.freeze(
        result.rows.map((row) => {
          const passed = Number(row.passed);
          const failed = Number(row.failed);
          return Object.freeze({
            id: row.id,
            modelCode: row.model_code,
            modelName: row.model_name,
            stepType: row.challenge_type,
            status: row.status,
            accountSize: row.account_size,
            purchases: Number(row.purchases),
            revenue: row.revenue,
            active: Number(row.active),
            pending: Number(row.pending),
            passed,
            failed,
            expired: Number(row.expired),
            funded: Number(row.funded),
            passRate:
              passed + failed === 0 ? null : ((passed * 100) / (passed + failed)).toFixed(2),
          });
        }),
      ),
    });
  }
}
