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

interface WeeklyTierRow extends QueryResultRow {
  id: string;
  model_code: string;
  model_name: string;
  challenge_type: string;
  status: string;
  account_size: string;
  base_price: string;
  weekly_price: string;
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

  async weeklyTiers() {
    const result = await this.clients.database.query<WeeklyTierRow>(
      `WITH purchases AS (
         SELECT checkout.challenge_product_id AS product_id,
                COUNT(*)::text AS purchases,
                COALESCE(SUM(CASE WHEN obligation.state='SETTLED' THEN obligation.amount ELSE 0 END),0)::text AS revenue
           FROM weekly_subscriptions subscription
           JOIN challenge_checkouts checkout ON checkout.id=subscription.initial_checkout_id
           JOIN billing_obligations obligation ON obligation.subscription_id=subscription.id
             AND obligation.purpose='SUBSCRIPTION_PURCHASE'
          WHERE (obligation.state='SETTLED' AND EXISTS (
                   SELECT 1 FROM payments payment WHERE payment.billing_obligation_id=obligation.id
                     AND payment.purpose='SUBSCRIPTION_PURCHASE' AND payment.status='CONFIRMED'))
             OR (obligation.state='PROMOTED' AND EXISTS (
                   SELECT 1 FROM coupon_grants grant_record WHERE grant_record.obligation_id=obligation.id))
          GROUP BY checkout.challenge_product_id
       ), challenge_counts AS (
         SELECT checkout.challenge_product_id AS product_id,
                COUNT(*) FILTER (WHERE challenge.status='ACTIVE')::text AS active,
                COUNT(*) FILTER (WHERE challenge.status='PENDING_ACTIVATION')::text AS pending,
                COUNT(*) FILTER (WHERE challenge.status='PASSED')::text AS passed,
                COUNT(*) FILTER (WHERE challenge.status='FAILED')::text AS failed,
                COUNT(*) FILTER (WHERE challenge.status='EXPIRED')::text AS expired
           FROM weekly_subscriptions subscription
           JOIN challenge_checkouts checkout ON checkout.id=subscription.initial_checkout_id
           JOIN challenges challenge ON challenge.id=subscription.evaluation_challenge_id
          GROUP BY checkout.challenge_product_id
       ), funded_counts AS (
         SELECT checkout.challenge_product_id AS product_id,COUNT(*)::text AS funded
           FROM weekly_subscriptions subscription
           JOIN challenge_checkouts checkout ON checkout.id=subscription.initial_checkout_id
           JOIN funded_accounts funded ON funded.id=subscription.funded_account_id
          GROUP BY checkout.challenge_product_id
       )
       SELECT product.id,model.model_code,model.model_name,model.challenge_type,product.status,
              product.account_size::text,product.base_price::text,
              COALESCE(price.unit_price,product.base_price)::text AS weekly_price,
              COALESCE(purchases.purchases,'0') AS purchases,COALESCE(purchases.revenue,'0') AS revenue,
              COALESCE(challenge_counts.active,'0') AS active,COALESCE(challenge_counts.pending,'0') AS pending,
              COALESCE(challenge_counts.passed,'0') AS passed,COALESCE(challenge_counts.failed,'0') AS failed,
              COALESCE(challenge_counts.expired,'0') AS expired,COALESCE(funded_counts.funded,'0') AS funded
         FROM challenge_products product
         JOIN challenge_models model ON model.id=product.model_id
           AND model.challenge_type IN ('ONE_STEP','TWO_STEP') AND model.status='ACTIVE'
         LEFT JOIN subscription_price_versions price ON price.plan=model.challenge_type
           AND price.account_size=product.account_size AND price.status='PUBLISHED'
         LEFT JOIN purchases ON purchases.product_id=product.id
         LEFT JOIN challenge_counts ON challenge_counts.product_id=product.id
         LEFT JOIN funded_counts ON funded_counts.product_id=product.id
        WHERE product.billing_kind='WEEKLY' AND product.status='ACTIVE' AND product.currency='USD'
          AND product.challenge_type=model.challenge_type
          AND product.account_size IN (10000,25000,50000,100000,200000)
        ORDER BY CASE model.challenge_type WHEN 'ONE_STEP' THEN 0 ELSE 1 END,product.account_size`,
      [],
    );
    return Object.freeze({
      generatedAt: new Date().toISOString(),
      definitions: Object.freeze({
        purchases:
          "Initial weekly subscription purchases with confirmed settled payment or a coupon grant",
        revenue:
          "USD settled initial weekly subscription amounts backed by confirmed payments; coupon grants contribute zero",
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
            basePrice: row.base_price,
            weeklyPrice: row.weekly_price,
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
