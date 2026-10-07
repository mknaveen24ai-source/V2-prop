import type { TraderAnalytics, TraderAnalyticsQuery } from "@propfirm/contracts/trading";
import type { DatabaseClient } from "@propfirm/database";
import { EXPECTED_CANONICAL_SYMBOLS } from "@propfirm/providers";
import { z } from "zod";

// SUM(NUMERIC) may exceed the stored numeric(24,8) precision. Never coerce it to Number.
const decimal = z
  .string()
  .max(128)
  .regex(/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/);
const count = z.number().int().nonnegative();
const dayExtremum = z.object({ date: z.string().date(), netRealizedPnl: decimal }).strict();
const analyticsSchema = z
  .object({
    summary: z
      .object({
        netRealizedPnl: decimal,
        grossRealizedPnl: decimal.nullable(),
        totalCommission: decimal,
        totalSwap: decimal,
        totalClosedTrades: count,
        winningTrades: count,
        losingTrades: count,
        breakevenTrades: count,
        winRate: decimal.nullable(),
        averageWin: decimal.nullable(),
        averageLoss: decimal.nullable(),
        largestWin: decimal.nullable(),
        largestLoss: decimal.nullable(),
        profitFactor: decimal.nullable(),
        expectancy: decimal.nullable(),
        averageTradePnl: decimal.nullable(),
        averageHoldingDurationSeconds: count.nullable(),
        bestTradingDay: dayExtremum.nullable(),
        worstTradingDay: dayExtremum.nullable(),
      })
      .strict(),
    direction: z
      .object({
        longTrades: count,
        shortTrades: count,
        longPnl: decimal,
        shortPnl: decimal,
        longWinRate: decimal.nullable(),
        shortWinRate: decimal.nullable(),
      })
      .strict(),
    daily: z.array(
      z
        .object({
          date: z.string().date(),
          netRealizedPnl: decimal,
          grossRealizedPnl: decimal.nullable(),
          tradeCount: count,
          winningTrades: count,
          losingTrades: count,
          breakevenTrades: count,
        })
        .strict(),
    ),
    symbols: z.array(
      z
        .object({
          symbol: z.enum(EXPECTED_CANONICAL_SYMBOLS),
          tradeCount: count,
          winningTrades: count,
          losingTrades: count,
          breakevenTrades: count,
          netRealizedPnl: decimal,
          grossRealizedPnl: decimal.nullable(),
          winRate: decimal,
          averageTradePnl: decimal,
          totalVolume: decimal,
        })
        .strict(),
    ),
  })
  .strict();

// One execution aggregation per CLOSED position, then one shared per-position CTE.
// Every financial JSON value is explicitly NUMERIC -> text inside PostgreSQL.
export const TRADER_ANALYTICS_SQL = `
WITH scoped_positions AS (
  SELECT p.id, p.symbol, p.side, p.opened_at, p.closed_at
    FROM positions p
   WHERE p.trading_account_id = $1::uuid
     AND p.status = 'CLOSED'
     AND ($2::text IS NULL OR p.symbol = $2)
     AND ($3::timestamptz IS NULL OR p.closed_at >= $3::timestamptz)
     AND ($4::timestamptz IS NULL OR p.closed_at <= $4::timestamptz)
), closed_trades AS MATERIALIZED (
  SELECT p.symbol, p.side,
         EXTRACT(EPOCH FROM (p.closed_at - p.opened_at)) AS duration_seconds,
         (p.closed_at AT TIME ZONE 'UTC')::date AS closed_day,
         fills.trade_net_pnl, fills.trade_gross_pnl,
         fills.trade_commission, fills.trade_swap, fills.closed_volume
    FROM scoped_positions p
    CROSS JOIN LATERAL (
      SELECT CASE WHEN COUNT(*) FILTER (WHERE e.execution_type <> 'OPEN') > 0
                       AND COUNT(*) FILTER (WHERE e.execution_type <> 'OPEN') =
                           COUNT(e.net_realized_pnl) FILTER (WHERE e.execution_type <> 'OPEN')
               THEN SUM(e.net_realized_pnl) FILTER (WHERE e.execution_type <> 'OPEN')
               ELSE NULL END AS trade_net_pnl,
             CASE WHEN COUNT(*) FILTER (WHERE e.execution_type <> 'OPEN') > 0
                       AND COUNT(*) FILTER (WHERE e.execution_type <> 'OPEN') =
                           COUNT(e.gross_realized_pnl) FILTER (WHERE e.execution_type <> 'OPEN')
               THEN SUM(e.gross_realized_pnl) FILTER (WHERE e.execution_type <> 'OPEN')
               ELSE NULL END AS trade_gross_pnl,
             SUM(e.commission) AS trade_commission,
             SUM(e.swap) AS trade_swap,
             SUM(e.volume) FILTER (WHERE e.execution_type <> 'OPEN') AS closed_volume
        FROM trade_executions e
       WHERE e.position_id = p.id
         AND e.trading_account_id = $1::uuid
         AND e.execution_type IN ('OPEN', 'CLOSE', 'PARTIAL_CLOSE', 'SL', 'TP', 'LIQUIDATION')
    ) fills
), summary_stats AS (
  SELECT ROUND(COALESCE(SUM(trade_net_pnl), 0), 8) AS net_pnl,
         CASE WHEN COUNT(*) = COUNT(trade_gross_pnl)
           THEN ROUND(COALESCE(SUM(trade_gross_pnl), 0), 8) ELSE NULL END AS gross_pnl,
         ROUND(COALESCE(SUM(trade_commission), 0), 8) AS commission,
         ROUND(COALESCE(SUM(trade_swap), 0), 8) AS swap,
         COUNT(*)::integer AS trades,
         COUNT(*) FILTER (WHERE trade_net_pnl > 0)::integer AS wins,
         COUNT(*) FILTER (WHERE trade_net_pnl < 0)::integer AS losses,
         COUNT(*) FILTER (WHERE trade_net_pnl = 0)::integer AS breakevens,
         ROUND(100::numeric * COUNT(*) FILTER (WHERE trade_net_pnl > 0)
               / NULLIF(COUNT(*), 0), 4) AS win_rate,
         ROUND(AVG(trade_net_pnl) FILTER (WHERE trade_net_pnl > 0), 8) AS average_win,
         ROUND(AVG(trade_net_pnl) FILTER (WHERE trade_net_pnl < 0), 8) AS average_loss,
         MAX(trade_net_pnl) FILTER (WHERE trade_net_pnl > 0) AS largest_win,
         MIN(trade_net_pnl) FILTER (WHERE trade_net_pnl < 0) AS largest_loss,
         ROUND(COALESCE(SUM(trade_net_pnl) FILTER (WHERE trade_net_pnl > 0), 0)
               / NULLIF(ABS(SUM(trade_net_pnl) FILTER (WHERE trade_net_pnl < 0)), 0), 4)
               AS profit_factor,
         ROUND(AVG(trade_net_pnl), 8) AS average_trade_pnl,
         ROUND(AVG(duration_seconds))::integer AS holding_seconds,
         COALESCE(BOOL_AND(trade_net_pnl IS NOT NULL), TRUE) AS net_evidence_complete
    FROM closed_trades
), direction_stats AS (
  SELECT COUNT(*) FILTER (WHERE side = 'BUY')::integer AS long_trades,
         COUNT(*) FILTER (WHERE side = 'SELL')::integer AS short_trades,
         ROUND(COALESCE(SUM(trade_net_pnl) FILTER (WHERE side = 'BUY'), 0), 8) AS long_pnl,
         ROUND(COALESCE(SUM(trade_net_pnl) FILTER (WHERE side = 'SELL'), 0), 8) AS short_pnl,
         ROUND(100::numeric * COUNT(*) FILTER (WHERE side = 'BUY' AND trade_net_pnl > 0)
               / NULLIF(COUNT(*) FILTER (WHERE side = 'BUY'), 0), 4) AS long_win_rate,
         ROUND(100::numeric * COUNT(*) FILTER (WHERE side = 'SELL' AND trade_net_pnl > 0)
               / NULLIF(COUNT(*) FILTER (WHERE side = 'SELL'), 0), 4) AS short_win_rate
    FROM closed_trades
), daily_stats AS (
  SELECT closed_day, SUM(trade_net_pnl) AS net_pnl,
         CASE WHEN COUNT(*) = COUNT(trade_gross_pnl)
           THEN SUM(trade_gross_pnl) ELSE NULL END AS gross_pnl,
         COUNT(*)::integer AS trades,
         COUNT(*) FILTER (WHERE trade_net_pnl > 0)::integer AS wins,
         COUNT(*) FILTER (WHERE trade_net_pnl < 0)::integer AS losses,
         COUNT(*) FILTER (WHERE trade_net_pnl = 0)::integer AS breakevens
    FROM closed_trades
   GROUP BY closed_day
), symbol_stats AS (
  SELECT symbol, COUNT(*)::integer AS trades,
         COUNT(*) FILTER (WHERE trade_net_pnl > 0)::integer AS wins,
         COUNT(*) FILTER (WHERE trade_net_pnl < 0)::integer AS losses,
         COUNT(*) FILTER (WHERE trade_net_pnl = 0)::integer AS breakevens,
         SUM(trade_net_pnl) AS net_pnl,
         CASE WHEN COUNT(*) = COUNT(trade_gross_pnl)
           THEN SUM(trade_gross_pnl) ELSE NULL END AS gross_pnl,
         ROUND(100::numeric * COUNT(*) FILTER (WHERE trade_net_pnl > 0) / COUNT(*), 4) AS win_rate,
         ROUND(AVG(trade_net_pnl), 8) AS average_trade_pnl,
         SUM(closed_volume) AS total_volume
    FROM closed_trades
   GROUP BY symbol
)
SELECT s.net_evidence_complete,
       JSON_BUILD_OBJECT(
         'summary', JSON_BUILD_OBJECT(
           'netRealizedPnl', s.net_pnl::text,
           'grossRealizedPnl', s.gross_pnl::text,
           'totalCommission', s.commission::text,
           'totalSwap', s.swap::text,
           'totalClosedTrades', s.trades,
           'winningTrades', s.wins,
           'losingTrades', s.losses,
           'breakevenTrades', s.breakevens,
           'winRate', s.win_rate::text,
           'averageWin', s.average_win::text,
           'averageLoss', s.average_loss::text,
           'largestWin', s.largest_win::text,
           'largestLoss', s.largest_loss::text,
           'profitFactor', s.profit_factor::text,
           'expectancy', s.average_trade_pnl::text,
           'averageTradePnl', s.average_trade_pnl::text,
           'averageHoldingDurationSeconds', s.holding_seconds,
           'bestTradingDay', (SELECT JSON_BUILD_OBJECT(
               'date', closed_day::text, 'netRealizedPnl', net_pnl::text)
             FROM daily_stats ORDER BY net_pnl DESC, closed_day ASC LIMIT 1),
           'worstTradingDay', (SELECT JSON_BUILD_OBJECT(
               'date', closed_day::text, 'netRealizedPnl', net_pnl::text)
             FROM daily_stats ORDER BY net_pnl ASC, closed_day ASC LIMIT 1)
         ),
         'direction', JSON_BUILD_OBJECT(
           'longTrades', d.long_trades,
           'shortTrades', d.short_trades,
           'longPnl', d.long_pnl::text,
           'shortPnl', d.short_pnl::text,
           'longWinRate', d.long_win_rate::text,
           'shortWinRate', d.short_win_rate::text
         ),
         'daily', COALESCE((SELECT JSON_AGG(JSON_BUILD_OBJECT(
           'date', closed_day::text,
           'netRealizedPnl', net_pnl::text,
           'grossRealizedPnl', gross_pnl::text,
           'tradeCount', trades,
           'winningTrades', wins,
           'losingTrades', losses,
           'breakevenTrades', breakevens
         ) ORDER BY closed_day ASC) FROM daily_stats), '[]'::json),
         'symbols', COALESCE((SELECT JSON_AGG(JSON_BUILD_OBJECT(
           'symbol', symbol,
           'tradeCount', trades,
           'winningTrades', wins,
           'losingTrades', losses,
           'breakevenTrades', breakevens,
           'netRealizedPnl', net_pnl::text,
           'grossRealizedPnl', gross_pnl::text,
           'winRate', win_rate::text,
           'averageTradePnl', average_trade_pnl::text,
           'totalVolume', total_volume::text
         ) ORDER BY trades DESC, symbol ASC) FROM symbol_stats), '[]'::json)
       ) AS analytics
  FROM summary_stats s CROSS JOIN direction_stats d`;

export function traderAnalyticsParameters(
  accountId: string,
  query: TraderAnalyticsQuery,
): readonly unknown[] {
  return [accountId, query.symbol ?? null, query.from ?? null, query.to ?? null];
}

export async function readTraderAnalytics(
  database: DatabaseClient,
  accountId: string,
  query: TraderAnalyticsQuery,
): Promise<TraderAnalytics> {
  const result = await database.query(
    TRADER_ANALYTICS_SQL,
    traderAnalyticsParameters(accountId, query),
  );
  const row = result.rows[0];
  const parsed = analyticsSchema.safeParse(row?.["analytics"]);
  // Missing net evidence cannot support exact classification or a non-null financial total.
  if (result.rows.length !== 1 || row?.["net_evidence_complete"] !== true || !parsed.success) {
    throw new Error("Invalid trader analytics execution evidence");
  }
  const { summary } = parsed.data;
  return Object.freeze({
    summary: Object.freeze({
      ...summary,
      bestTradingDay:
        summary.bestTradingDay === null ? null : Object.freeze(summary.bestTradingDay),
      worstTradingDay:
        summary.worstTradingDay === null ? null : Object.freeze(summary.worstTradingDay),
    }),
    direction: Object.freeze(parsed.data.direction),
    daily: Object.freeze(parsed.data.daily.map((day) => Object.freeze(day))),
    symbols: Object.freeze(parsed.data.symbols.map((symbol) => Object.freeze(symbol))),
  });
}
