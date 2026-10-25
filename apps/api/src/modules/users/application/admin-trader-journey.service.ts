import { Inject, Injectable } from "@nestjs/common";
import type { QueryResultRow } from "@propfirm/database";
import { challengeModelDisplayName } from "@propfirm/shared/challenge-products";
import { RuntimeClients } from "../../../platform/infrastructure/runtime-clients.js";

interface ChallengeRow extends QueryResultRow {
  id: string;
  model_name: string | null;
  account_size: string;
  phase: number;
  status: string;
  created_at: Date;
  completed_at: Date | null;
}
interface AccountRow extends QueryResultRow {
  id: string;
  public_account_id: string;
  purpose: string;
  status: string;
  balance: string;
  equity: string;
  realized_pnl: string;
  open_positions: string;
  overall_floor: string | null;
  daily_floor: string | null;
  risk_captured_at: Date | null;
}
interface OrderRow extends QueryResultRow {
  id: string;
  public_order_id: string;
  status: string;
  final_amount: string;
  currency: string;
  quantity: number;
  created_at: Date;
}
interface KycRow extends QueryResultRow {
  id: string;
  status: string;
  trigger_type: string;
  created_at: Date;
  submitted_at: Date | null;
  reviewed_at: Date | null;
}
interface FundedRow extends QueryResultRow {
  id: string;
  public_account_id: string;
  status: string;
  size: string;
  inactivity_deadline_at: Date | null;
  activated_at: Date | null;
}
interface PayoutRow extends QueryResultRow {
  id: string;
  public_payout_id: string;
  status: string;
  requested_gross: string;
  trader_net: string | null;
  requested_at: Date;
  paid_at: Date | null;
}
interface PaymentRow extends QueryResultRow {
  id: string;
  public_payment_id: string;
  status: string;
  purpose: string;
  asset: string;
  created_at: Date;
}
interface BreachRow extends QueryResultRow {
  id: string;
  public_account_id: string;
  rule_type: string;
  status: string;
  observed_equity: string;
  detected_at: Date;
}

@Injectable()
export class AdminTraderJourneyService {
  constructor(@Inject(RuntimeClients) private readonly clients: RuntimeClients) {}

  async read(userId: string) {
    const db = this.clients.database;
    const [challenges, accounts, orders, kyc, funded, payouts, payments, breaches] =
      await Promise.all([
        db.query<ChallengeRow>(
          `SELECT challenge.id,model.model_name,challenge.original_account_size::text AS account_size,
                challenge.current_phase_number AS phase,challenge.status,challenge.created_at,challenge.completed_at
           FROM challenges challenge LEFT JOIN challenge_models model ON model.id=challenge.challenge_model_id
          WHERE challenge.user_id=$1 ORDER BY challenge.created_at DESC,challenge.id DESC LIMIT 20`,
          [userId],
        ),
        db.query<AccountRow>(
          `SELECT account.id,account.public_account_id,account.purpose,account.status,
                account.balance::text,account.equity_snapshot::text AS equity,
                account.realized_pnl_snapshot::text AS realized_pnl,
                (SELECT COUNT(*) FROM positions position WHERE position.trading_account_id=account.id AND position.status='OPEN')::text AS open_positions,
                drawdown.current_floor::text AS overall_floor,daily.daily_floor::text AS daily_floor,
                daily.captured_at AS risk_captured_at
           FROM trading_accounts account
           LEFT JOIN drawdown_states drawdown ON drawdown.trading_account_id=account.id
           LEFT JOIN LATERAL (SELECT daily_floor,captured_at FROM daily_risk_states
             WHERE trading_account_id=account.id ORDER BY captured_at DESC LIMIT 1) daily ON true
          WHERE account.user_id=$1 ORDER BY account.created_at DESC,account.id DESC LIMIT 20`,
          [userId],
        ),
        db.query<OrderRow>(
          `SELECT orders.id,orders.public_order_id,orders.status,orders.final_amount::text,
                orders.currency,checkout.quantity,orders.created_at
           FROM challenge_orders orders JOIN challenge_checkouts checkout ON checkout.id=orders.checkout_id
          WHERE orders.user_id=$1 ORDER BY orders.created_at DESC,orders.id DESC LIMIT 20`,
          [userId],
        ),
        db.query<KycRow>(
          `SELECT id,status,trigger_type,created_at,submitted_at,reviewed_at FROM kyc_cases
          WHERE user_id=$1 ORDER BY created_at DESC,id DESC LIMIT 20`,
          [userId],
        ),
        db.query<FundedRow>(
          `SELECT id,public_account_id,status,current_funded_size::text AS size,
                inactivity_deadline_at,activated_at FROM funded_accounts
          WHERE user_id=$1 ORDER BY created_at DESC,id DESC LIMIT 20`,
          [userId],
        ),
        db.query<PayoutRow>(
          `SELECT id,public_payout_id,status,requested_gross_amount::text AS requested_gross,
                trader_net_amount::text AS trader_net,requested_at,paid_at FROM payout_requests
          WHERE user_id=$1 ORDER BY requested_at DESC,id DESC LIMIT 20`,
          [userId],
        ),
        db.query<PaymentRow>(
          `SELECT id,public_payment_id,status,purpose,asset,created_at FROM payments
          WHERE user_id=$1 ORDER BY created_at DESC,id DESC LIMIT 20`,
          [userId],
        ),
        db.query<BreachRow>(
          `SELECT breach.id,account.public_account_id,breach.rule_type,breach.status,
                breach.observed_equity::text,breach.detected_at
           FROM risk_breaches breach JOIN trading_accounts account ON account.id=breach.trading_account_id
          WHERE account.user_id=$1 ORDER BY breach.detected_at DESC,breach.id DESC LIMIT 20`,
          [userId],
        ),
      ]);
    return Object.freeze({
      limitPerSection: 20,
      challenges: challenges.rows.map((row) => ({
        id: row.id,
        modelName: challengeModelDisplayName(row.model_name),
        accountSize: row.account_size,
        phase: row.phase,
        status: row.status,
        createdAt: row.created_at.toISOString(),
        completedAt: row.completed_at?.toISOString() ?? null,
      })),
      accounts: accounts.rows.map((row) => ({
        id: row.id,
        publicAccountId: row.public_account_id,
        purpose: row.purpose,
        status: row.status,
        balance: row.balance,
        equity: row.equity,
        realizedPnl: row.realized_pnl,
        openPositions: Number(row.open_positions),
        overallFloor: row.overall_floor,
        dailyFloor: row.daily_floor,
        riskCapturedAt: row.risk_captured_at?.toISOString() ?? null,
      })),
      orders: orders.rows.map((row) => ({
        id: row.id,
        publicOrderId: row.public_order_id,
        status: row.status,
        finalAmount: row.final_amount,
        currency: row.currency,
        quantity: row.quantity,
        createdAt: row.created_at.toISOString(),
      })),
      kyc: kyc.rows.map((row) => ({
        id: row.id,
        status: row.status,
        triggerType: row.trigger_type,
        createdAt: row.created_at.toISOString(),
        submittedAt: row.submitted_at?.toISOString() ?? null,
        reviewedAt: row.reviewed_at?.toISOString() ?? null,
      })),
      funded: funded.rows.map((row) => ({
        id: row.id,
        publicAccountId: row.public_account_id,
        status: row.status,
        size: row.size,
        activatedAt: row.activated_at?.toISOString() ?? null,
        inactivityDeadlineAt: row.inactivity_deadline_at?.toISOString() ?? null,
      })),
      payouts: payouts.rows.map((row) => ({
        id: row.id,
        publicPayoutId: row.public_payout_id,
        status: row.status,
        requestedGross: row.requested_gross,
        traderNet: row.trader_net,
        requestedAt: row.requested_at.toISOString(),
        paidAt: row.paid_at?.toISOString() ?? null,
      })),
      payments: payments.rows.map((row) => ({
        id: row.id,
        publicPaymentId: row.public_payment_id,
        status: row.status,
        purpose: row.purpose,
        asset: row.asset,
        createdAt: row.created_at.toISOString(),
      })),
      breaches: breaches.rows.map((row) => ({
        id: row.id,
        publicAccountId: row.public_account_id,
        ruleType: row.rule_type,
        status: row.status,
        observedEquity: row.observed_equity,
        detectedAt: row.detected_at.toISOString(),
      })),
    });
  }
}
