import { Inject, Injectable } from "@nestjs/common";
import { withTransaction, type QueryResultRow } from "@propfirm/database";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import type { AdminAnalyticsFilters } from "./admin-analytics.schemas.js";
import {
  ADMIN_ANALYTICS_CATALOG,
  ADMIN_ANALYTICS_GROUPS,
  type AdminAnalyticsGroup,
  type AdminMetricDefinition,
} from "./admin-analytics.catalog.js";

const DAY_MILLISECONDS = 86_400_000;
const DEFAULT_WINDOW_DAYS = 30;
const MAXIMUM_WINDOW_DAYS = 366;

interface AnalyticsWindow {
  readonly fromDate: string;
  readonly toDate: string;
  readonly fromInclusive: Date;
  readonly toExclusive: Date;
}

interface MetricRow extends QueryResultRow {
  readonly [key: string]: string | null;
}

interface TrendRow extends QueryResultRow {
  readonly utc_date: string;
  readonly gross_settled_sales: string;
  readonly net_closed_pnl: string;
  readonly risk_breaches: string;
}

interface SymbolRow extends QueryResultRow {
  readonly symbol: string;
  readonly closed_trades: string;
  readonly net_closed_pnl: string;
  readonly win_rate: string | null;
}

class AdminAnalyticsInputError extends Error {
  override readonly name = "AdminAnalyticsInputError";
  readonly code = "VALIDATION_FAILED";
}

function utcDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function parseUtcDate(value: string, field: string): Date {
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.valueOf()) || utcDate(parsed) !== value) {
    throw new AdminAnalyticsInputError(
      `The analytics ${field.toLowerCase()} date must be a real UTC calendar date`,
    );
  }
  return parsed;
}

export function resolveAnalyticsWindow(
  filters: AdminAnalyticsFilters,
  now = new Date(),
): AnalyticsWindow {
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const defaultTo = today;
  const to = filters.to === undefined ? defaultTo : parseUtcDate(filters.to, "TO");
  const from =
    filters.from === undefined
      ? new Date(to.getTime() - (DEFAULT_WINDOW_DAYS - 1) * DAY_MILLISECONDS)
      : parseUtcDate(filters.from, "FROM");
  if (from > to) {
    throw new AdminAnalyticsInputError("The analytics start date must not be after the end date");
  }
  const toExclusive = new Date(to.getTime() + DAY_MILLISECONDS);
  const days = (toExclusive.getTime() - from.getTime()) / DAY_MILLISECONDS;
  if (!Number.isSafeInteger(days) || days < 1 || days > MAXIMUM_WINDOW_DAYS) {
    throw new AdminAnalyticsInputError("The analytics window must be between 1 and 366 days");
  }
  return Object.freeze({
    fromDate: utcDate(from),
    toDate: utcDate(to),
    fromInclusive: from,
    toExclusive,
  });
}

function oneRow(result: { readonly rows: readonly MetricRow[] }, family: string): MetricRow {
  const row = result.rows[0];
  if (row === undefined) throw new Error(`ADMIN_ANALYTICS_${family}_UNAVAILABLE`);
  return row;
}

function metricValue(row: MetricRow, definition: AdminMetricDefinition) {
  if (!(definition.id in row)) {
    throw new Error(`ADMIN_ANALYTICS_METRIC_MISSING:${definition.id}`);
  }
  const value = row[definition.id];
  if (value !== null && typeof value !== "string") {
    throw new Error(`ADMIN_ANALYTICS_METRIC_INVALID:${definition.id}`);
  }
  return Object.freeze({
    ...definition,
    value,
    status: value === null ? definition.nullStatus : ("AVAILABLE" as const),
  });
}

const CORE_QUERY = `
WITH paid_orders AS (
  SELECT orders.id,orders.user_id,orders.final_amount,orders.discount_amount,orders.completed_at,
         checkout.checkout_kind
    FROM challenge_orders orders
    LEFT JOIN challenge_checkouts checkout ON checkout.id=orders.checkout_id
   WHERE orders.source='PURCHASE' AND orders.status='COMPLETED'
     AND orders.completed_at >= $1 AND orders.completed_at < $2
     AND EXISTS (
       SELECT 1 FROM payments payment
        WHERE payment.challenge_checkout_id=orders.checkout_id
          AND payment.purpose='CHALLENGE_PURCHASE' AND payment.status='CONFIRMED'
     )
), paid_order_sizes AS (
  SELECT paid.id,COUNT(item.id) FILTER (WHERE item.status='FULFILLED')::numeric AS item_count
    FROM paid_orders paid
    LEFT JOIN challenge_order_items item ON item.order_id=paid.id
   GROUP BY paid.id
), terminal_challenges AS (
  SELECT status FROM challenges
   WHERE (status='PASSED' AND completed_at >= $1 AND completed_at < $2)
      OR (status='FAILED' AND failed_at >= $1 AND failed_at < $2)
), terminal_reservations AS (
  SELECT status FROM challenge_inventory_reservations
   WHERE status IN ('CONSUMED','EXPIRED','RELEASED') AND updated_at >= $1 AND updated_at < $2
)
SELECT
  (SELECT COUNT(*) FROM trade_executions WHERE execution_type='LIQUIDATION' AND executed_at >= $1 AND executed_at < $2)::text AS recorded_liquidations,
  (SELECT COUNT(*) FROM trading_accounts WHERE created_at >= $1 AND created_at < $2)::text AS new_accounts,
  (SELECT COUNT(*) FROM trading_accounts WHERE status='CLOSED')::text AS closed_accounts,
  (SELECT COUNT(*) FROM trading_accounts WHERE status='FAILED')::text AS failed_accounts,
  (SELECT COUNT(*) FROM challenges c JOIN challenge_orders o ON o.id=c.challenge_order_id WHERE o.source='PURCHASE' AND o.status='COMPLETED' AND c.created_at >= $1 AND c.created_at < $2 AND EXISTS (SELECT 1 FROM payments p WHERE p.challenge_checkout_id=o.checkout_id AND p.purpose='CHALLENGE_PURCHASE' AND p.status='CONFIRMED'))::text AS purchased_evaluations,
  (SELECT COUNT(DISTINCT p.challenge_id) FROM challenge_phase_attempts a JOIN challenge_phases p ON p.id=a.challenge_phase_id WHERE a.started_at >= $1 AND a.started_at < $2)::text AS started_evaluations,
  (SELECT COUNT(DISTINCT p.challenge_id) FROM challenge_phase_attempts a JOIN challenge_phases p ON p.id=a.challenge_phase_id JOIN trading_accounts t ON t.id=a.trading_account_id WHERE a.status IN ('ACTIVE','PENDING_ADMIN_REVIEW','HELD') AND t.equity_snapshot >= t.starting_balance*(1+p.profit_target_pct/100))::text AS target_reached_evaluations,
  (SELECT COUNT(*) FROM payout_requests WHERE status='REQUESTED')::text AS payout_requested,
  (SELECT COUNT(*) FROM payout_requests WHERE status='APPROVED')::text AS payout_approved,
  (SELECT COUNT(*) FROM payout_requests WHERE status='PROCESSING')::text AS payout_processing,
  (SELECT COUNT(*) FROM payout_requests WHERE status='PAID')::text AS payout_paid,
  (SELECT COUNT(*) FROM payout_requests WHERE status='REJECTED')::text AS payout_rejected,
  (SELECT COUNT(*)::text FROM users) AS registered_traders,
  (SELECT COUNT(*)::text FROM users WHERE created_at >= $1 AND created_at < $2) AS new_traders,
  (SELECT COUNT(DISTINCT user_id)::text FROM trading_accounts WHERE status='ACTIVE') AS active_traders,
  (SELECT COUNT(DISTINCT user_id)::text FROM challenges WHERE status='ACTIVE') AS traders_with_active_challenges,
  (SELECT COUNT(DISTINCT user_id)::text FROM funded_accounts WHERE status='ACTIVE') AS traders_with_active_funded,
  (SELECT COUNT(*)::text FROM challenges) AS total_challenges,
  (SELECT COUNT(*)::text FROM challenges WHERE status='ACTIVE') AS active_challenges,
  (SELECT COALESCE(SUM(final_amount),0)::text FROM paid_orders) AS gross_settled_sales,
  (SELECT COUNT(*)::text FROM paid_orders) AS paid_order_count,
  (SELECT ROUND(AVG(final_amount),8)::text FROM paid_orders) AS average_order_value,
  (SELECT ROUND(PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY final_amount)::numeric,8)::text FROM paid_orders) AS median_order_value,
  (SELECT COALESCE(SUM(trader_net_amount),0)::text FROM payout_requests WHERE status='PAID' AND paid_at >= $1 AND paid_at < $2) AS completed_payout_net,
  (SELECT COUNT(*) FILTER (WHERE status='PASSED')::text FROM terminal_challenges) AS passed_challenges,
  (SELECT COUNT(*) FILTER (WHERE status='FAILED')::text FROM terminal_challenges) AS failed_challenges,
  (SELECT ROUND(100::numeric * COUNT(*) FILTER (WHERE status='PASSED') / NULLIF(COUNT(*),0),2)::text FROM terminal_challenges) AS challenge_pass_rate,
  (SELECT ROUND(100::numeric * COUNT(*) FILTER (WHERE status='FAILED') / NULLIF(COUNT(*),0),2)::text FROM terminal_challenges) AS challenge_fail_rate,
  (SELECT COUNT(*)::text FROM challenge_phase_attempts WHERE status='PENDING_ADMIN_REVIEW') AS pending_challenge_reviews,
  (SELECT COUNT(*)::text FROM challenge_phases WHERE phase_number=1 AND status='PASSED' AND completed_at >= $1 AND completed_at < $2) AS phase_1_passes,
  (SELECT COUNT(*)::text FROM challenge_phases WHERE phase_number=2 AND status='PASSED' AND completed_at >= $1 AND completed_at < $2) AS phase_2_passes,
  (SELECT COUNT(*)::text FROM challenge_phases WHERE phase_number=3 AND status='PASSED' AND completed_at >= $1 AND completed_at < $2) AS phase_3_passes,
  (SELECT ROUND(AVG(EXTRACT(EPOCH FROM completed_at-started_at))::numeric,2)::text FROM challenge_phase_attempts WHERE status='PASSED' AND started_at IS NOT NULL AND completed_at >= $1 AND completed_at < $2) AS average_phase_qualification_seconds,
  (SELECT ROUND(PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM completed_at-started_at))::numeric,2)::text FROM challenge_phase_attempts WHERE status='PASSED' AND started_at IS NOT NULL AND completed_at >= $1 AND completed_at < $2) AS median_phase_qualification_seconds,
  (SELECT ROUND(AVG(EXTRACT(EPOCH FROM failed_at-started_at))::numeric,2)::text FROM challenge_phase_attempts WHERE status='FAILED' AND started_at IS NOT NULL AND failed_at >= $1 AND failed_at < $2) AS average_failure_seconds,
  (SELECT ROUND(PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM failed_at-started_at))::numeric,2)::text FROM challenge_phase_attempts WHERE status='FAILED' AND started_at IS NOT NULL AND failed_at >= $1 AND failed_at < $2) AS median_failure_seconds,
  (SELECT COALESCE(SUM(allocated_quantity-sold_quantity-reserved_quantity),0)::text FROM challenge_inventory_windows WHERE status='ACTIVE' AND mode='LIMITED') AS limited_available_inventory,
  (SELECT COALESCE(SUM(reserved_quantity),0)::text FROM challenge_inventory_windows WHERE status='ACTIVE') AS reserved_inventory,
  (SELECT COUNT(*)::text FROM challenge_inventory_windows WHERE status='SOLD_OUT') AS sold_out_skus,
  (SELECT COUNT(*)::text FROM challenge_inventory_windows WHERE status='ACTIVE' AND mode='LIMITED' AND allocated_quantity>0 AND allocated_quantity-sold_quantity-reserved_quantity>0 AND (allocated_quantity-sold_quantity-reserved_quantity)*100 <= allocated_quantity*low_stock_threshold_percent) AS low_stock_skus,
  (SELECT COUNT(*)::text FROM challenge_inventory_reservations WHERE created_at >= $1 AND created_at < $2) AS reservation_count,
  (SELECT ROUND(100::numeric*COUNT(*) FILTER (WHERE status='EXPIRED')/NULLIF(COUNT(*),0),2)::text FROM terminal_reservations) AS reservation_expiry_rate,
  (SELECT ROUND(100::numeric*COUNT(*) FILTER (WHERE status='CONSUMED')/NULLIF(COUNT(*),0),2)::text FROM terminal_reservations) AS reservation_fulfillment_rate,
  (SELECT ROUND(100::numeric*SUM(sold_quantity)/NULLIF(SUM(allocated_quantity),0),2)::text FROM challenge_inventory_windows WHERE mode='LIMITED') AS limited_sell_through_rate,
  (SELECT ROUND(AVG(item_count),2)::text FROM paid_order_sizes) AS average_bundle_size,
  (SELECT ROUND(PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY item_count)::numeric,2)::text FROM paid_order_sizes) AS median_bundle_size,
  (SELECT ROUND(100::numeric*COUNT(*) FILTER (WHERE item_count=1)/NULLIF(COUNT(*),0),2)::text FROM paid_order_sizes) AS single_account_order_percent,
  (SELECT ROUND(100::numeric*COUNT(*) FILTER (WHERE item_count>1)/NULLIF(COUNT(*),0),2)::text FROM paid_order_sizes) AS multi_account_order_percent`;

const TRADING_QUERY = `
WITH closed_trades AS (
  SELECT position.id,position.side,position.symbol,position.opened_at,position.closed_at,
         account.purpose,SUM(execution.net_realized_pnl) AS net_pnl,
         CASE WHEN BOOL_AND(execution.gross_realized_pnl IS NOT NULL)
              THEN SUM(execution.gross_realized_pnl) END AS gross_pnl
    FROM positions position
    JOIN trading_accounts account ON account.id=position.trading_account_id
    JOIN trade_executions execution ON execution.position_id=position.id
      AND execution.execution_type IN ('CLOSE','PARTIAL_CLOSE','SL','TP','LIQUIDATION')
   WHERE position.status='CLOSED' AND position.closed_at >= $1 AND position.closed_at < $2
   GROUP BY position.id,position.side,position.symbol,position.opened_at,position.closed_at,account.purpose
  HAVING BOOL_AND(execution.net_realized_pnl IS NOT NULL)
), latest_daily AS (
  SELECT DISTINCT ON (trading_account_id) trading_account_id,daily_reference,daily_floor
    FROM daily_risk_states ORDER BY trading_account_id,broker_trading_day DESC,captured_at DESC
), risk_utilization AS (
  SELECT account.id,account.purpose,
    CASE WHEN daily.daily_reference>daily.daily_floor THEN
      GREATEST(0::numeric,LEAST(100::numeric,100*(daily.daily_reference-account.equity_snapshot)/(daily.daily_reference-daily.daily_floor))) END AS daily_util,
    CASE WHEN COALESCE(drawdown.highest_balance,drawdown.reference_balance)>drawdown.current_floor THEN
      GREATEST(0::numeric,LEAST(100::numeric,100*(COALESCE(drawdown.highest_balance,drawdown.reference_balance)-account.equity_snapshot)/(COALESCE(drawdown.highest_balance,drawdown.reference_balance)-drawdown.current_floor))) END AS overall_util,
    drawdown.drawdown_type
  FROM trading_accounts account
  LEFT JOIN latest_daily daily ON daily.trading_account_id=account.id
  LEFT JOIN drawdown_states drawdown ON drawdown.trading_account_id=account.id
  WHERE account.status='ACTIVE'
), account_utilization AS (
  SELECT *,GREATEST(daily_util,overall_util) AS utilization FROM risk_utilization
), axis_ideas AS (
  SELECT idea.* FROM challenge_trading_ideas idea
  JOIN challenge_phase_attempts attempt ON attempt.id=idea.challenge_phase_attempt_id
  JOIN challenge_phases phase ON phase.id=attempt.challenge_phase_id
  JOIN challenges challenge ON challenge.id=phase.challenge_id
  JOIN challenge_model_rule_versions rule ON rule.id=challenge.model_rule_version_id
  WHERE rule.special_rule_type='AXIS_IDEA_RISK'
)
SELECT
  (SELECT COUNT(*)::text FROM closed_trades) AS closed_trades,
  (SELECT COUNT(*) FILTER (WHERE net_pnl>0)::text FROM closed_trades) AS winning_trades,
  (SELECT COUNT(*) FILTER (WHERE net_pnl<0)::text FROM closed_trades) AS losing_trades,
  (SELECT COUNT(*) FILTER (WHERE net_pnl=0)::text FROM closed_trades) AS breakeven_trades,
  (SELECT ROUND(100::numeric*COUNT(*) FILTER (WHERE net_pnl>0)/NULLIF(COUNT(*),0),2)::text FROM closed_trades) AS trade_win_rate,
  (SELECT CASE
     WHEN COUNT(*)>0 AND COUNT(*) FILTER (WHERE gross_pnl IS NOT NULL)=0 THEN NULL
     ELSE COALESCE(SUM(gross_pnl) FILTER (WHERE gross_pnl>0),0)::text
   END FROM closed_trades) AS gross_trading_profit,
  (SELECT CASE
     WHEN COUNT(*)>0 AND COUNT(*) FILTER (WHERE gross_pnl IS NOT NULL)=0 THEN NULL
     ELSE COALESCE(ABS(SUM(gross_pnl) FILTER (WHERE gross_pnl<0)),0)::text
   END FROM closed_trades) AS gross_trading_loss,
  (SELECT COALESCE(SUM(net_pnl),0)::text FROM closed_trades) AS net_closed_pnl,
  (SELECT ROUND(AVG(net_pnl) FILTER (WHERE net_pnl>0),8)::text FROM closed_trades) AS average_win,
  (SELECT ROUND(ABS(AVG(net_pnl) FILTER (WHERE net_pnl<0)),8)::text FROM closed_trades) AS average_loss,
  (SELECT ROUND(PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY net_pnl) FILTER (WHERE net_pnl>0)::numeric,8)::text FROM closed_trades) AS median_win,
  (SELECT ROUND(ABS(PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY net_pnl) FILTER (WHERE net_pnl<0))::numeric,8)::text FROM closed_trades) AS median_loss,
  (SELECT ROUND(SUM(net_pnl) FILTER (WHERE net_pnl>0)/NULLIF(ABS(SUM(net_pnl) FILTER (WHERE net_pnl<0)),0),4)::text FROM closed_trades) AS profit_factor,
  (SELECT ROUND(AVG(net_pnl),8)::text FROM closed_trades) AS expectancy_per_trade,
  (SELECT ROUND(AVG(EXTRACT(EPOCH FROM closed_at-opened_at))::numeric,2)::text FROM closed_trades) AS average_holding_seconds,
  (SELECT ROUND(PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM closed_at-opened_at))::numeric,2)::text FROM closed_trades) AS median_holding_seconds,
  (SELECT MAX(net_pnl)::text FROM closed_trades WHERE net_pnl>0) AS largest_winner,
  (SELECT ABS(MIN(net_pnl))::text FROM closed_trades WHERE net_pnl<0) AS largest_loser,
  (SELECT COUNT(*) FILTER (WHERE side='BUY')::text FROM closed_trades) AS long_trade_count,
  (SELECT COUNT(*) FILTER (WHERE side='SELL')::text FROM closed_trades) AS short_trade_count,
  (SELECT ROUND(100::numeric*COUNT(*) FILTER (WHERE side='BUY' AND net_pnl>0)/NULLIF(COUNT(*) FILTER (WHERE side='BUY'),0),2)::text FROM closed_trades) AS long_win_rate,
  (SELECT ROUND(100::numeric*COUNT(*) FILTER (WHERE side='SELL' AND net_pnl>0)/NULLIF(COUNT(*) FILTER (WHERE side='SELL'),0),2)::text FROM closed_trades) AS short_win_rate,
  (SELECT COUNT(*) FILTER (WHERE utilization>=0 AND utilization<25)::text FROM account_utilization) AS risk_bucket_0_25,
  (SELECT COUNT(*) FILTER (WHERE utilization>=25 AND utilization<50)::text FROM account_utilization) AS risk_bucket_25_50,
  (SELECT COUNT(*) FILTER (WHERE utilization>=50 AND utilization<75)::text FROM account_utilization) AS risk_bucket_50_75,
  (SELECT COUNT(*) FILTER (WHERE utilization>=75 AND utilization<90)::text FROM account_utilization) AS risk_bucket_75_90,
  (SELECT COUNT(*) FILTER (WHERE utilization>=90 AND utilization<=100)::text FROM account_utilization) AS risk_bucket_90_100,
  (SELECT COUNT(*) FILTER (WHERE daily_util>=90 AND daily_util<=100)::text FROM account_utilization) AS near_daily_floor,
  (SELECT COUNT(*) FILTER (WHERE overall_util>=90 AND overall_util<=100)::text FROM account_utilization) AS near_overall_floor,
  (SELECT COUNT(*)::text FROM risk_breaches WHERE detected_at >= $1 AND detected_at < $2) AS breaches,
  (SELECT COUNT(*)::text FROM risk_breaches WHERE detected_at >= $1 AND detected_at < $2 AND rule_type IN ('RISK-CH-DL-005','COMPETITION_DAILY_LOSS')) AS daily_loss_breaches,
  (SELECT COUNT(*)::text FROM risk_breaches WHERE detected_at >= $1 AND detected_at < $2 AND rule_type IN ('RISK-CH-MD-007','FUNDED_STATIC_MAX_LOSS','COMPETITION_MAXIMUM_DRAWDOWN')) AS overall_loss_breaches,
  (SELECT COUNT(*)::text FROM risk_breaches WHERE detected_at >= $1 AND detected_at < $2 AND rule_type='NEWS-010') AS news_rule_breaches,
  (SELECT COUNT(*) FILTER (WHERE purpose='FUNDED' AND drawdown_type='STATIC' AND overall_util>=90 AND overall_util<=100)::text FROM account_utilization) AS funded_near_static_floor,
  (SELECT ROUND(AVG(utilization),2)::text FROM account_utilization WHERE utilization IS NOT NULL) AS average_risk_utilization,
  (SELECT COUNT(*)::text FROM axis_ideas WHERE opened_at >= $1 AND opened_at < $2) AS axis_total_ideas,
  (SELECT COUNT(*)::text FROM axis_ideas WHERE status='ACTIVE') AS axis_active_ideas,
  (SELECT COUNT(*)::text FROM axis_ideas WHERE status='CLOSED' AND closed_at >= $1 AND closed_at < $2) AS axis_completed_ideas,
  (SELECT ROUND(AVG(planned_risk_percent),8)::text FROM axis_ideas WHERE opened_at >= $1 AND opened_at < $2 AND planned_risk_percent IS NOT NULL) AS axis_average_planned_risk,
  (SELECT ROUND(PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY planned_risk_percent)::numeric,8)::text FROM axis_ideas WHERE opened_at >= $1 AND opened_at < $2 AND planned_risk_percent IS NOT NULL) AS axis_median_planned_risk,
  (SELECT MAX(planned_risk_percent)::text FROM axis_ideas WHERE opened_at >= $1 AND opened_at < $2) AS axis_maximum_planned_risk,
  (SELECT ROUND(AVG(EXTRACT(EPOCH FROM closed_at-opened_at))::numeric,2)::text FROM axis_ideas WHERE status='CLOSED' AND closed_at >= $1 AND closed_at < $2) AS axis_average_duration_seconds,
  (SELECT COUNT(*)::text FROM axis_ideas WHERE opened_at >= $1 AND opened_at < $2 AND valid_stop_loss=false) AS axis_invalid_stop_loss,
  (SELECT COUNT(*)::text FROM news_rule_events WHERE occurred_at >= $1 AND occurred_at < $2 AND disposition='WARNING') AS first_news_strikes,
  (SELECT COUNT(*)::text FROM news_rule_events WHERE occurred_at >= $1 AND occurred_at < $2 AND disposition='BREACH') AS second_news_strike_breaches,
  (SELECT COUNT(DISTINCT trading_account_id)::text FROM news_rule_events WHERE occurred_at >= $1 AND occurred_at < $2) AS news_affected_accounts,
  (SELECT COUNT(DISTINCT account.user_id)::text FROM news_rule_events event JOIN trading_accounts account ON account.id=event.trading_account_id WHERE event.occurred_at >= $1 AND event.occurred_at < $2) AS news_affected_traders,
  (SELECT COUNT(*)::text FROM funded_accounts WHERE status='ACTIVE') AS active_funded_accounts,
  (SELECT COUNT(*)::text FROM funded_accounts WHERE status IN ('PENDING_ACTIVATION','FUNDED_ACTIVATION_PENDING')) AS activation_pending_funded,
  (SELECT COUNT(DISTINCT user_id)::text FROM funded_accounts) AS unique_funded_traders,
  (SELECT COUNT(*)::text FROM funded_accounts WHERE original_funded_size=5000) AS funded_5k_accounts,
  (SELECT COUNT(*)::text FROM funded_accounts WHERE original_funded_size=10000) AS funded_10k_accounts,
  (SELECT COALESCE(SUM(net_pnl),0)::text FROM closed_trades WHERE purpose='FUNDED') AS funded_closed_pnl,
  (SELECT COUNT(*)::text FROM funded_accounts WHERE status='ACTIVE' AND inactivity_deadline_at>$3::timestamptz AND inactivity_deadline_at<=$3::timestamptz+INTERVAL '7 days') AS funded_inactivity_approaching,
  (SELECT COUNT(*)::text FROM funded_accounts WHERE status='FAILED') AS failed_funded_accounts`;

const OPERATIONS_QUERY = `
WITH payment_window AS (
  SELECT * FROM payments WHERE created_at >= $1 AND created_at < $2
), terminal_competition_entries AS (
  SELECT status FROM competition_entries WHERE participant_type='REAL' AND status IN ('ENDED','DISQUALIFIED','WITHDRAWN')
), terminal_kyc AS (
  SELECT status FROM kyc_cases WHERE status IN ('APPROVED','REJECTED')
), terminal_support AS (
  SELECT ticket_id,MIN(created_at) AS terminal_at
    FROM ticket_status_events
   WHERE to_status IN ('RESOLVED','CLOSED') AND created_at >= $1 AND created_at < $2
   GROUP BY ticket_id
), support_lifecycle AS (
  SELECT COUNT(*) AS terminal_count,
         COUNT(*) FILTER (WHERE EXISTS (
           SELECT 1 FROM ticket_status_events reopened
            WHERE reopened.ticket_id=terminal.ticket_id
              AND reopened.from_status IN ('RESOLVED','CLOSED')
              AND reopened.to_status IN ('NEW','OPEN','WAITING_ON_CUSTOMER','WAITING_INTERNAL','ESCALATED')
              AND reopened.created_at>=terminal.terminal_at AND reopened.created_at<$2
         )) AS reopened_count
    FROM terminal_support terminal
)
SELECT
  (SELECT COUNT(*)::text FROM payment_window) AS payment_attempts,
  (SELECT ROUND(100::numeric*COUNT(*) FILTER (WHERE status='CONFIRMED')/NULLIF(COUNT(*),0),2)::text FROM payment_window) AS payment_settlement_rate,
  (SELECT COUNT(*)::text FROM payments WHERE status IN ('CREATED','AWAITING_PAYMENT','DETECTED','CONFIRMING')) AS pending_payments,
  (SELECT COUNT(*)::text FROM payments WHERE status IN ('MISMATCH_REVIEW','MANUAL_REVIEW')) AS manual_review_payments,
  (SELECT COUNT(*)::text FROM payments WHERE status='FAILED' AND updated_at >= $1 AND updated_at < $2) AS failed_payments,
  (SELECT COUNT(*)::text FROM payments WHERE status='EXPIRED' AND updated_at >= $1 AND updated_at < $2) AS expired_payments,
  (SELECT ROUND(AVG(EXTRACT(EPOCH FROM confirmed_at-created_at))::numeric,2)::text FROM payments WHERE status='CONFIRMED' AND confirmed_at >= $1 AND confirmed_at < $2) AS average_settlement_seconds,
  (SELECT ROUND(PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM confirmed_at-created_at))::numeric,2)::text FROM payments WHERE status='CONFIRMED' AND confirmed_at >= $1 AND confirmed_at < $2) AS median_settlement_seconds,
  (SELECT COUNT(*)::text FROM payment_events WHERE received_at >= $1 AND received_at < $2 AND safe_metadata->>'isRedelivery'='true') AS duplicate_payment_callbacks,
  (SELECT COUNT(*)::text FROM payment_provider_invoices WHERE provider='PLISIO' AND first_seen_at >= $1 AND first_seen_at < $2) AS plisio_invoices_created,
  (SELECT COUNT(*)::text FROM payment_provider_invoices WHERE provider='PLISIO' AND provider_status='new') AS plisio_invoices_new,
  (SELECT COUNT(*)::text FROM payment_provider_invoices WHERE provider='PLISIO' AND provider_status='pending') AS plisio_invoices_pending,
  (SELECT COUNT(*)::text FROM payment_provider_invoices WHERE provider='PLISIO' AND provider_status='pending internal') AS plisio_invoices_pending_internal,
  (SELECT COUNT(*)::text FROM payment_provider_invoices WHERE provider='PLISIO' AND provider_status='completed') AS plisio_invoices_completed,
  (SELECT COUNT(*)::text FROM payment_provider_invoices WHERE provider='PLISIO' AND provider_status='expired') AS plisio_invoices_expired,
  (SELECT COUNT(*)::text FROM payment_provider_invoices WHERE provider='PLISIO' AND provider_status='error') AS plisio_invoices_error,
  (SELECT COUNT(*)::text FROM payment_provider_invoices WHERE provider='PLISIO' AND provider_status IN ('cancelled','cancelled duplicate')) AS plisio_invoices_cancelled,
  (SELECT COUNT(*)::text FROM payments WHERE provider='PLISIO' AND status='CREATE_UNKNOWN') AS plisio_create_unknown,
  (SELECT COUNT(*)::text FROM payments WHERE provider='PLISIO' AND provider_status='create_failed' AND updated_at >= $1 AND updated_at < $2) AS plisio_create_failures,
  (SELECT COUNT(*)::text FROM payments WHERE provider='PLISIO' AND status IN ('MISMATCH_REVIEW','MANUAL_REVIEW')) AS plisio_manual_review_queue,
  (SELECT COUNT(*)::text FROM payments WHERE provider='PLISIO' AND manual_review_reason IN ('LATE_PAYMENT','LATE_OR_PARTIAL_PAYMENT','RESERVATION_EXPIRED') AND updated_at >= $1 AND updated_at < $2) AS plisio_late_payments,
  (SELECT COUNT(*)::text FROM security_events WHERE event_type='PLISIO_CALLBACK_SIGNATURE_INVALID' AND created_at >= $1 AND created_at < $2) AS plisio_callback_verification_failures,
  (SELECT COUNT(*)::text FROM payment_events WHERE provider='PLISIO' AND received_at >= $1 AND received_at < $2 AND safe_metadata->>'isRedelivery'='true') AS plisio_callback_replays,
  (SELECT COUNT(*)::text FROM payment_reconciliation_attempts WHERE provider='PLISIO' AND trigger IN ('CREATE_RECOVERY','SCHEDULED') AND outcome='SUCCEEDED' AND completed_at >= $1 AND completed_at < $2) AS plisio_reconciliation_recoveries,
  (SELECT COUNT(*)::text FROM payment_reconciliation_attempts WHERE provider='PLISIO' AND outcome='FAILED' AND completed_at >= $1 AND completed_at < $2) AS plisio_reconciliation_failures,
  (SELECT COUNT(*)::text FROM payments WHERE provider='PLISIO' AND status IN ('CREATED','CREATE_UNKNOWN','AWAITING_PAYMENT','DETECTED','CONFIRMING') AND COALESCE(next_reconciliation_at,updated_at) <= $3) AS plisio_reconciliation_backlog,
  (SELECT COUNT(*)::text FROM payment_provider_invoices WHERE provider='PLISIO' AND (relationship='CHILD' OR switch_id IS NOT NULL) AND first_seen_at >= $1 AND first_seen_at < $2) AS plisio_invoice_switches,
  (SELECT COUNT(*)::text
     FROM payments payment
    WHERE payment.purpose='CHALLENGE_PURCHASE' AND payment.status='CONFIRMED'
      AND payment.confirmed_at >= $1 AND payment.confirmed_at < $2
      AND EXISTS (
        SELECT 1
          FROM challenge_checkouts checkout
         WHERE checkout.id=payment.challenge_checkout_id
           AND (
             (checkout.checkout_kind='SINGLE' AND
               (SELECT COUNT(*) FROM challenge_orders orders
                 WHERE orders.checkout_id=checkout.id AND orders.status='COMPLETED') < checkout.quantity)
             OR
             (checkout.checkout_kind='BUNDLE' AND (
               (SELECT COUNT(*) FROM challenge_orders orders
                 WHERE orders.checkout_id=checkout.id AND orders.status='COMPLETED') < 1
               OR
               (SELECT COUNT(*) FROM challenge_order_items item
                  JOIN challenge_orders orders ON orders.id=item.order_id
                 WHERE orders.checkout_id=checkout.id AND item.status='FULFILLED') < checkout.quantity
             ))
           )
      )) AS paid_provisioning_failed,
  (SELECT COUNT(*)::text FROM kyc_cases WHERE status='REQUIRED') AS kyc_required,
  (SELECT COUNT(*)::text FROM kyc_cases WHERE status='SUBMITTED') AS kyc_submitted,
  (SELECT COUNT(*)::text FROM kyc_cases WHERE status='UNDER_REVIEW') AS kyc_under_review,
  (SELECT COUNT(*)::text FROM kyc_cases WHERE status='RESUBMISSION_REQUIRED') AS kyc_resubmission_required,
  (SELECT COUNT(*)::text FROM kyc_cases WHERE status='APPROVED') AS kyc_approved,
  (SELECT COUNT(*)::text FROM kyc_cases WHERE status='REJECTED') AS kyc_rejected,
  (SELECT ROUND(100::numeric*COUNT(*) FILTER (WHERE status='APPROVED')/NULLIF(COUNT(*),0),2)::text FROM terminal_kyc) AS kyc_approval_rate,
  (SELECT ROUND(100::numeric*COUNT(*) FILTER (WHERE status='REJECTED')/NULLIF(COUNT(*),0),2)::text FROM terminal_kyc) AS kyc_rejection_rate,
  (SELECT ROUND(100::numeric*COUNT(*) FILTER (WHERE decision='REQUEST_RESUBMISSION')/NULLIF(COUNT(*),0),2)::text FROM kyc_reviews WHERE created_at >= $1 AND created_at < $2) AS kyc_resubmission_rate,
  (SELECT ROUND(AVG(EXTRACT(EPOCH FROM reviewed_at-submitted_at))::numeric,2)::text FROM kyc_cases WHERE reviewed_at >= $1 AND reviewed_at < $2 AND submitted_at IS NOT NULL) AS average_kyc_review_seconds,
  (SELECT ROUND(PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM reviewed_at-submitted_at))::numeric,2)::text FROM kyc_cases WHERE reviewed_at >= $1 AND reviewed_at < $2 AND submitted_at IS NOT NULL) AS median_kyc_review_seconds,
  (SELECT COUNT(*)::text FROM payout_requests WHERE requested_at >= $1 AND requested_at < $2) AS payout_requests,
  (SELECT COUNT(*)::text FROM payout_requests WHERE status IN ('REQUESTED','UNDER_REVIEW','APPROVED','PROCESSING')) AS pending_payouts,
  (SELECT COUNT(*)::text FROM payout_requests WHERE status='PAID' AND paid_at >= $1 AND paid_at < $2) AS completed_payouts,
  (SELECT COUNT(*)::text FROM payout_requests WHERE status='REJECTED' AND rejected_at >= $1 AND rejected_at < $2) AS rejected_payouts,
  (SELECT COALESCE(SUM(requested_gross_amount),0)::text FROM payout_requests WHERE requested_at >= $1 AND requested_at < $2) AS total_payout_requested,
  (SELECT COALESCE(SUM(trader_net_amount),0)::text FROM payout_requests WHERE status='PAID' AND paid_at >= $1 AND paid_at < $2) AS total_payout_completed,
  (SELECT ROUND(AVG(trader_net_amount),8)::text FROM payout_requests WHERE status='PAID' AND paid_at >= $1 AND paid_at < $2) AS average_completed_payout,
  (SELECT ROUND(PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY trader_net_amount)::numeric,8)::text FROM payout_requests WHERE status='PAID' AND paid_at >= $1 AND paid_at < $2) AS median_completed_payout,
  (SELECT ROUND(AVG(EXTRACT(EPOCH FROM paid_at-requested_at))::numeric,2)::text FROM payout_requests WHERE status='PAID' AND paid_at >= $1 AND paid_at < $2) AS average_payout_completion_seconds,
  (SELECT COUNT(*)::text FROM competition_entries WHERE participant_type='REAL' AND registered_at >= $1 AND registered_at < $2) AS competition_registrations,
  (SELECT COUNT(*)::text FROM competition_entries WHERE participant_type='REAL' AND status='ACTIVE') AS active_competition_participants,
  (SELECT ROUND(100::numeric*COUNT(*) FILTER (WHERE status='ENDED')/NULLIF(COUNT(*),0),2)::text FROM terminal_competition_entries) AS competition_completion_rate,
  (SELECT ROUND(100::numeric*COUNT(*) FILTER (WHERE status='DISQUALIFIED')/NULLIF(COUNT(*),0),2)::text FROM terminal_competition_entries) AS competition_dq_rate,
  (SELECT ROUND(AVG(profit_percent),8)::text FROM competition_rank_projections WHERE participant_type='REAL') AS average_competition_return,
  (SELECT ROUND(PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY profit_percent)::numeric,8)::text FROM competition_rank_projections WHERE participant_type='REAL') AS median_competition_return,
  (SELECT COUNT(*)::text FROM competition_rank_projections WHERE participant_type='REAL' AND prize_eligible=true) AS prize_eligible_real_participants,
  (SELECT COUNT(*)::text FROM support_tickets WHERE status NOT IN ('RESOLVED','CLOSED')) AS open_support_cases,
  (SELECT COUNT(*)::text FROM support_tickets WHERE status NOT IN ('RESOLVED','CLOSED') AND priority='URGENT') AS urgent_support_cases,
  (SELECT ROUND(AVG(EXTRACT(EPOCH FROM resolved_at-created_at))::numeric,2)::text FROM support_tickets WHERE resolved_at >= $1 AND resolved_at < $2) AS average_support_resolution_seconds,
  (SELECT ROUND(100::numeric*reopened_count/NULLIF(terminal_count,0),2)::text FROM support_lifecycle) AS reopened_support_rate,
  (SELECT COUNT(*)::text FROM support_tickets WHERE category='PAYMENT' AND created_at >= $1 AND created_at < $2) AS support_payment_cases,
  (SELECT COUNT(*)::text FROM support_tickets WHERE category='KYC' AND created_at >= $1 AND created_at < $2) AS support_kyc_cases,
  (SELECT COUNT(*)::text FROM support_tickets WHERE category='PAYOUT' AND created_at >= $1 AND created_at < $2) AS support_payout_cases,
  (SELECT COUNT(*)::text FROM support_tickets WHERE category='COMPETITION' AND created_at >= $1 AND created_at < $2) AS support_competition_cases,
  (SELECT COUNT(*)::text FROM admin_identities WHERE status='ACTIVE') AS active_admin_users,
  (SELECT COUNT(*)::text FROM security_events WHERE principal_type='ADMIN' AND event_type='ADMIN_PASSWORD_LOGIN_FAILED' AND success=false AND created_at >= $1 AND created_at < $2) AS admin_login_failures,
  (SELECT COUNT(*)::text FROM security_events WHERE principal_type='ADMIN' AND event_type='ADMIN_SECOND_FACTOR_FAILED' AND success=false AND created_at >= $1 AND created_at < $2) AS admin_second_factor_failures,
  (SELECT COUNT(*)::text FROM security_events WHERE principal_type='ADMIN' AND event_type='BREAK_GLASS_ACTIVATED' AND success=true AND created_at >= $1 AND created_at < $2) AS break_glass_activations,
  (SELECT COUNT(*)::text FROM admin_governance_requests WHERE created_at >= $1 AND created_at < $2) AS four_eyes_requests,
  (SELECT COUNT(*)::text FROM admin_governance_requests WHERE status='APPROVED' AND decision_at >= $1 AND decision_at < $2) AS four_eyes_approvals,
  (SELECT COUNT(*)::text FROM admin_governance_requests WHERE status='REJECTED' AND decision_at >= $1 AND decision_at < $2) AS four_eyes_rejections,
  (SELECT COUNT(*)::text FROM admin_sessions WHERE revoked_at >= $1 AND revoked_at < $2) AS admin_session_revocations,
  (SELECT COUNT(*)::text FROM outbox_messages WHERE published_at IS NULL) AS outbox_pending,
  (SELECT COUNT(*)::text FROM outbox_messages WHERE published_at IS NULL AND last_error_code IS NOT NULL) AS outbox_failed,
  (SELECT ROUND(EXTRACT(EPOCH FROM ($3::timestamptz-MIN(created_at)))::numeric,2)::text FROM outbox_messages WHERE published_at IS NULL) AS oldest_pending_outbox_seconds,
  (SELECT COUNT(*)::text FROM competition_operations WHERE status IN ('PENDING','RETRYABLE_FAILURE')) AS competition_jobs_pending,
  (SELECT COUNT(*)::text FROM competition_operations WHERE status='FINAL_FAILURE') AS competition_jobs_failed,
  (SELECT COUNT(*)::text FROM outbox_messages WHERE published_at IS NULL AND event_type ILIKE '%REEVALUAT%') AS rule_reevaluation_pending`;

const TREND_QUERY = `
WITH days AS (
  SELECT generated_day::date AS day
    FROM generate_series(
      ($1::timestamptz AT TIME ZONE 'UTC')::timestamp,
      ($2::timestamptz AT TIME ZONE 'UTC')::timestamp-INTERVAL '1 day',
      INTERVAL '1 day'
    ) AS generated_day
), sales AS (
  SELECT date_trunc('day',orders.completed_at AT TIME ZONE 'UTC')::date AS day,
         SUM(orders.final_amount) AS amount
    FROM challenge_orders orders
   WHERE orders.source='PURCHASE' AND orders.status='COMPLETED'
     AND orders.completed_at >= $1 AND orders.completed_at < $2
     AND EXISTS (SELECT 1 FROM payments payment WHERE payment.challenge_checkout_id=orders.checkout_id AND payment.purpose='CHALLENGE_PURCHASE' AND payment.status='CONFIRMED')
   GROUP BY 1
), closed_positions AS (
  SELECT position.id,date_trunc('day',position.closed_at AT TIME ZONE 'UTC')::date AS day,
         SUM(execution.net_realized_pnl) AS amount
    FROM positions position
    JOIN trade_executions execution ON execution.position_id=position.id
      AND execution.execution_type IN ('CLOSE','PARTIAL_CLOSE','SL','TP','LIQUIDATION')
   WHERE position.status='CLOSED' AND position.closed_at >= $1 AND position.closed_at < $2
   GROUP BY position.id,position.closed_at
  HAVING BOOL_AND(execution.net_realized_pnl IS NOT NULL)
), closed AS (
  SELECT day,SUM(amount) AS amount FROM closed_positions GROUP BY day
), breaches AS (
  SELECT date_trunc('day',detected_at AT TIME ZONE 'UTC')::date AS day,COUNT(*) AS count
    FROM risk_breaches WHERE detected_at >= $1 AND detected_at < $2 GROUP BY 1
)
SELECT to_char(days.day,'YYYY-MM-DD') AS utc_date,
       COALESCE(sales.amount,0)::text AS gross_settled_sales,
       COALESCE(closed.amount,0)::text AS net_closed_pnl,
       COALESCE(breaches.count,0)::text AS risk_breaches
  FROM days
  LEFT JOIN sales ON sales.day=days.day
  LEFT JOIN closed ON closed.day=days.day
  LEFT JOIN breaches ON breaches.day=days.day
 ORDER BY days.day`;

const SYMBOL_QUERY = `
WITH closed_trades AS (
  SELECT position.id,position.symbol,SUM(execution.net_realized_pnl) AS net_pnl
    FROM positions position
    JOIN trade_executions execution ON execution.position_id=position.id
      AND execution.execution_type IN ('CLOSE','PARTIAL_CLOSE','SL','TP','LIQUIDATION')
   WHERE position.status='CLOSED' AND position.closed_at >= $1 AND position.closed_at < $2
   GROUP BY position.id,position.symbol
  HAVING BOOL_AND(execution.net_realized_pnl IS NOT NULL)
)
SELECT symbol,COUNT(*)::text AS closed_trades,COALESCE(SUM(net_pnl),0)::text AS net_closed_pnl,
       ROUND(100::numeric*COUNT(*) FILTER (WHERE net_pnl>0)/NULLIF(COUNT(*),0),2)::text AS win_rate
  FROM closed_trades GROUP BY symbol ORDER BY COUNT(*) DESC,symbol LIMIT 25`;

const SALES_SIZE_QUERY = `
WITH paid AS (
 SELECT o.id,o.product_snapshot,o.final_amount FROM challenge_orders o
 WHERE o.source='PURCHASE' AND o.status='COMPLETED' AND o.completed_at >= $1 AND o.completed_at < $2
 AND EXISTS (SELECT 1 FROM payments p WHERE p.challenge_checkout_id=o.checkout_id AND p.purpose='CHALLENGE_PURCHASE' AND p.status='CONFIRMED')
), units AS (
 SELECT item.product_snapshot->>'accountSize' AS account_size,item.unit_final_amount AS amount
 FROM paid JOIN challenge_order_items item ON item.order_id=paid.id AND item.status='FULFILLED'
 UNION ALL
 SELECT paid.product_snapshot->>'accountSize',paid.final_amount FROM paid
 WHERE NOT EXISTS (SELECT 1 FROM challenge_order_items item WHERE item.order_id=paid.id)
)
SELECT account_size,COUNT(*)::text AS sales, SUM(amount)::text AS revenue
FROM units GROUP BY account_size ORDER BY account_size NULLS LAST`;

@Injectable()
export class AdminAnalyticsService {
  constructor(@Inject(RuntimeClients) private readonly clients: RuntimeClients) {}

  async read(filters: AdminAnalyticsFilters, now = new Date()) {
    const window = resolveAnalyticsWindow(filters, now);
    const windowParameters = [window.fromInclusive, window.toExclusive] as const;
    const snapshotParameters = [window.fromInclusive, window.toExclusive, now] as const;
    return withTransaction(this.clients.database.pool, async (transaction) => {
      await transaction.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY", []);
      const coreResult = await transaction.query<MetricRow>(CORE_QUERY, windowParameters);
      const tradingResult = await transaction.query<MetricRow>(TRADING_QUERY, snapshotParameters);
      const operationsResult = await transaction.query<MetricRow>(
        OPERATIONS_QUERY,
        snapshotParameters,
      );
      const trendResult = await transaction.query<TrendRow>(TREND_QUERY, windowParameters);
      const symbolResult = await transaction.query<SymbolRow>(SYMBOL_QUERY, windowParameters);
      const sizeResult = await transaction.query<
        { account_size: string | null; sales: string; revenue: string } & QueryResultRow
      >(SALES_SIZE_QUERY, windowParameters);
      const raw: MetricRow = Object.assign(
        {},
        oneRow(coreResult, "CORE"),
        oneRow(tradingResult, "TRADING"),
        oneRow(operationsResult, "OPERATIONS"),
      );
      const metrics = ADMIN_ANALYTICS_CATALOG.map((definition) => metricValue(raw, definition));
      const groups = ADMIN_ANALYTICS_GROUPS.map((group: AdminAnalyticsGroup) =>
        Object.freeze({
          id: group,
          metrics: Object.freeze(metrics.filter((item) => item.group === group)),
        }),
      ).filter((group) => group.metrics.length > 0);
      return Object.freeze({
        generatedAt: now.toISOString(),
        dataAsOf: now.toISOString(),
        timezone: "UTC" as const,
        window: Object.freeze({
          from: window.fromDate,
          to: window.toDate,
          fromInclusive: window.fromInclusive.toISOString(),
          toExclusive: window.toExclusive.toISOString(),
        }),
        metricCount: metrics.length,
        groups: Object.freeze(groups),
        series: Object.freeze({
          daily: Object.freeze(
            trendResult.rows.map((row) =>
              Object.freeze({
                date: row.utc_date,
                grossSettledSales: row.gross_settled_sales,
                netClosedPnl: row.net_closed_pnl,
                riskBreaches: row.risk_breaches,
              }),
            ),
          ),
        }),
        breakdowns: Object.freeze({
          salesByAccountSize: Object.freeze(
            sizeResult.rows.map((row) =>
              Object.freeze({
                accountSize: row.account_size,
                sales: row.sales,
                revenue: row.revenue,
              }),
            ),
          ),
          tradingBySymbol: Object.freeze(
            symbolResult.rows.map((row) =>
              Object.freeze({
                symbol: row.symbol,
                closedTrades: row.closed_trades,
                netClosedPnl: row.net_closed_pnl,
                winRate: row.win_rate,
              }),
            ),
          ),
        }),
      });
    });
  }
}
