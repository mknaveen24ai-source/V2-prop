import type { DatabaseClient, QueryResultRow } from "@propfirm/database";
import { WEEKLY_AFFILIATE_RATES, type WeeklyBillingService } from "./weekly-billing-service.js";

export class BillingReadService {
  constructor(
    private readonly database: DatabaseClient,
    private readonly billing: WeeklyBillingService,
  ) {}
  async dashboard(userId: string, page = 0) {
    const at = this.billing.calendar.now(),
      week = this.billing.calendar.weekStart(at);
    const windowStart = new Date(week.getTime() + 5 * 86400000),
      windowEnd = new Date(week.getTime() + 7 * 86400000);
    const ids = await this.database.query<
      { id: string; account_size: string; product_id: string } & QueryResultRow
    >(
      "SELECT s.id,s.account_size,c.challenge_product_id product_id FROM weekly_subscriptions s JOIN challenge_checkouts c ON c.id=s.initial_checkout_id WHERE s.user_id=$1 ORDER BY s.created_at DESC,s.id LIMIT 101 OFFSET $2",
      [userId, page * 100],
    );
    const subscriptions = await Promise.all(
      ids.rows.slice(0, 100).map(async (s) => {
        const eligibility = await this.billing.eligibility(userId, s.id);
        const deadline =
          eligibility.paidThrough && new Date(eligibility.paidThrough) > at
            ? eligibility.paidThrough
            : eligibility.fundedAccountId
              ? windowEnd.toISOString()
              : null;
        return {
          accountSize: s.account_size,
          productId: s.product_id,
          ...eligibility,
          nextRenewalDeadline: deadline,
          nextPaymentWindow: deadline
            ? {
                start: new Date(new Date(deadline).getTime() - 2 * 86400000).toISOString(),
                end: deadline,
              }
            : null,
        };
      }),
    );
    const payments = await this.database.query(
      `SELECT o.id AS obligation_id,o.subscription_id,o.purpose,o.amount,o.commission_basis,o.period_start,o.period_end,o.deadline,o.state AS obligation_state,o.invoice_issued_at,o.invoice_valid_until,o.settled_at,o.waived_from,
      p.public_payment_id AS payment_id,p.status AS payment_status,p.provider_metadata->>'checkoutLink' AS checkout_link,p.expires_at
      FROM billing_obligations o JOIN weekly_subscriptions s ON s.id=o.subscription_id LEFT JOIN payments p ON p.billing_obligation_id=o.id
      WHERE s.user_id=$1 ORDER BY o.created_at DESC,o.id LIMIT 201 OFFSET $2`,
      [userId, page * 200],
    );
    return {
      asOf: at.toISOString(),
      paymentWindowOpen: this.billing.calendar.paymentWindowOpen(at),
      nextPaymentWindow: { start: windowStart.toISOString(), end: windowEnd.toISOString() },
      nextEligibleWeek: windowEnd.toISOString(),
      subscriptions,
      payments: payments.rows.slice(0, 200),
      page,
      nextPage: ids.rows.length > 100 || payments.rows.length > 200 ? page + 1 : null,
    };
  }
  async affiliate(userId: string, page = 0) {
    const codes = await this.database.query(
      "SELECT c.code_display AS code,c.status FROM affiliate_codes c JOIN affiliate_profiles p ON p.id=c.affiliate_id WHERE p.user_id=$1 ORDER BY c.created_at,c.id",
      [userId],
    );
    const attribution = await this.database.query(
      "SELECT c.code_display AS code,l.qualifying_purchase_count,l.updated_at FROM affiliate_customer_links l LEFT JOIN affiliate_codes c ON c.id=l.affiliate_code_id WHERE l.user_id=$1",
      [userId],
    );
    const commissions = await this.database.query(
      `SELECT c.id,c.rate,c.basis,c.amount,c.created_at,o.purpose,p.public_payment_id AS payment_id FROM weekly_affiliate_commissions c JOIN affiliate_profiles a ON a.id=c.affiliate_id JOIN billing_obligations o ON o.id=c.obligation_id JOIN payments p ON p.id=c.payment_id WHERE a.user_id=$1 ORDER BY c.created_at DESC,c.id LIMIT 201 OFFSET $2`,
      [userId, page * 200],
    );
    return {
      codes: codes.rows,
      attribution: attribution.rows[0] ?? null,
      commissions: commissions.rows.slice(0, 200),
      page,
      nextPage: commissions.rows.length > 200 ? page + 1 : null,
      firstPurchaseRate: WEEKLY_AFFILIATE_RATES.firstPurchase,
      subsequentRate: WEEKLY_AFFILIATE_RATES.subsequent,
      unlockBasis: "NORMAL_WEEKLY_FEE",
    };
  }
  async admin(page = 0) {
    const [
      products,
      subscriptions,
      obligations,
      financial,
      schedules,
      closures,
      attempts,
      commissions,
      workers,
      attribution,
      ledger,
    ] = await Promise.all([
      this.database.query(
        "SELECT p.id,p.account_size,p.base_price,p.billing_kind,p.status FROM challenge_products p JOIN challenge_models m ON m.id=p.model_id WHERE p.status='ACTIVE' AND p.billing_kind='WEEKLY' AND m.status='ACTIVE' AND m.model_code='PROP_VENTURAS_ONE_STEP' AND p.challenge_type='ONE_STEP' ORDER BY p.account_size",
        [],
      ),
      this.database.query(
        "SELECT id,user_id,account_size,weekly_fee,unlock_fee,billing_state,paid_through,renewal_anchor,evaluation_challenge_id,funded_account_id FROM weekly_subscriptions ORDER BY updated_at DESC,id LIMIT 201 OFFSET $1",
        [page * 200],
      ),
      this.database.query(
        "SELECT o.id,o.subscription_id,o.purpose,o.amount,o.commission_basis,o.period_start,o.period_end,o.deadline,o.state,o.invoice_issued_at,o.invoice_valid_until,o.settled_at,o.settlement_identifier,o.waived_from,o.affiliate_code_id,p.public_payment_id,p.status AS payment_status,p.provider,p.provider_reference FROM billing_obligations o LEFT JOIN payments p ON p.billing_obligation_id=o.id ORDER BY o.created_at DESC,o.id LIMIT 201 OFFSET $1",
        [page * 200],
      ),
      this.database.query(
        "SELECT COALESCE((SELECT sum(o.amount) FROM billing_obligations o WHERE o.state='SETTLED'),0)::text AS settled_obligations,COALESCE((SELECT sum(c.amount) FROM weekly_affiliate_commissions c),0)::text AS recorded_commission_liability,COALESCE((SELECT sum(CASE WHEN e.direction='CREDIT' THEN e.amount ELSE -e.amount END) FROM ledger_entries e WHERE e.ledger_scope='SUBSCRIPTION_REVENUE'),0)::text AS subscription_revenue",
        [],
      ),
      this.database.query(
        "SELECT id,symbol,document,verified_at,created_at FROM instrument_session_schedules ORDER BY verified_at DESC,id LIMIT 201 OFFSET $1",
        [page * 200],
      ),
      this.database.query(
        "SELECT * FROM friday_close_intents ORDER BY mandatory_close_at DESC,id LIMIT 201 OFFSET $1",
        [page * 200],
      ),
      this.database.query(
        "SELECT * FROM friday_close_attempts ORDER BY created_at DESC,id LIMIT 201 OFFSET $1",
        [page * 200],
      ),
      this.database.query(
        "SELECT c.id,c.affiliate_id,c.affiliate_code_id,c.payment_id,c.rate,c.basis,c.amount,c.created_at FROM weekly_affiliate_commissions c ORDER BY c.created_at DESC,c.id LIMIT 201 OFFSET $1",
        [page * 200],
      ),
      this.database.query(
        "SELECT name,status,last_seen_at,last_completed_at,details FROM worker_heartbeats ORDER BY name",
        [],
      ),
      this.database.query(
        "SELECT l.user_id,l.affiliate_id,c.code_display AS code,l.qualifying_purchase_count,l.updated_at FROM affiliate_customer_links l LEFT JOIN affiliate_codes c ON c.id=l.affiliate_code_id ORDER BY l.updated_at DESC LIMIT 201 OFFSET $1",
        [page * 200],
      ),
      this.database.query(
        "SELECT t.id,t.transaction_type,t.source_id,t.idempotency_key,t.occurred_at,e.ledger_scope,e.direction,e.amount,e.currency FROM ledger_transactions t JOIN ledger_entries e ON e.ledger_transaction_id=t.id WHERE t.transaction_type IN ('WEEKLY_BILLING_RECEIPT','WEEKLY_BILLING_CORRECTION') ORDER BY t.occurred_at DESC,t.id LIMIT 201 OFFSET $1",
        [page * 200],
      ),
    ]);
    return {
      page,
      nextPage: [
        subscriptions,
        obligations,
        schedules,
        closures,
        attempts,
        commissions,
        attribution,
        ledger,
      ].some((r) => r.rows.length > 200)
        ? page + 1
        : null,
      workers: workers.rows,
      attribution: attribution.rows.slice(0, 200),
      ledger: ledger.rows.slice(0, 200),
      products: products.rows,
      subscriptions: subscriptions.rows.slice(0, 200),
      obligations: obligations.rows.slice(0, 200),
      financial: financial.rows[0],
      schedules: schedules.rows.slice(0, 200),
      closures: closures.rows.slice(0, 200),
      attempts: attempts.rows.slice(0, 200),
      commissions: commissions.rows.slice(0, 200),
      limit: 200,
    };
  }
}
