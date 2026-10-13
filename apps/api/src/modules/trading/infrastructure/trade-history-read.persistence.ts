import type {
  TraderCompletedTrade,
  TraderTradeHistory,
  TraderTradeHistoryQuery,
} from "@propfirm/contracts/trading";
import type { DatabaseClient } from "@propfirm/database";
import { EXPECTED_CANONICAL_SYMBOLS } from "@propfirm/providers";
import { z } from "zod";

// Aggregates and NUMERIC division can exceed the stored numeric(24,8) precision.
const decimal = z
  .string()
  .max(128)
  .regex(/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/);
const executionSchema = z
  .object({
    id: z.string().uuid(),
    executionType: z.enum(["OPEN", "CLOSE", "PARTIAL_CLOSE", "SL", "TP", "LIQUIDATION"]),
    side: z.enum(["BUY", "SELL"]),
    volume: decimal,
    executionPrice: decimal,
    commission: decimal,
    swap: decimal,
    grossRealizedPnl: decimal.nullable(),
    netRealizedPnl: decimal.nullable(),
    executedAt: z.string().datetime(),
  })
  .strict();
const tradeSchema = z
  .object({
    tradeId: z.string().uuid(),
    symbol: z.enum(EXPECTED_CANONICAL_SYMBOLS),
    side: z.enum(["BUY", "SELL"]),
    initialVolume: decimal,
    closedVolume: decimal.nullable(),
    entryPrice: decimal,
    averageExitPrice: decimal.nullable(),
    grossRealizedPnl: decimal.nullable(),
    netRealizedPnl: decimal.nullable(),
    commission: decimal.nullable(),
    swap: decimal.nullable(),
    openedAt: z.string().datetime(),
    closedAt: z.string().datetime(),
    closeReason: z
      .enum([
        "MANUAL",
        "STOP_LOSS",
        "TAKE_PROFIT",
        "BREACH_LIQUIDATION",
        "NEWS_WINDOW",
        "COMPETITION_END",
        "FRIDAY_SESSION_CLOSE",
      ])
      .nullable(),
    executionCount: z.number().int().nonnegative(),
    executions: z.array(executionSchema),
  })
  .strict();

// Page positions BEFORE aggregating executions, including the single look-ahead row.
// Every financial value, particularly inside JSON, is explicitly NUMERIC -> text.
export const TRADE_HISTORY_SQL = `
SELECT p.id, p.symbol, p.side, p.initial_volume::text, p.entry_price::text,
       p.opened_at, p.closed_at,
       fills.closed_volume, fills.average_exit_price,
       fills.gross_realized_pnl, fills.net_realized_pnl, fills.commission, fills.swap,
       COALESCE(fills.final_close_reason, CASE fills.final_execution_type
         WHEN 'CLOSE' THEN 'MANUAL'
         WHEN 'SL' THEN 'STOP_LOSS'
         WHEN 'TP' THEN 'TAKE_PROFIT'
         WHEN 'LIQUIDATION' THEN 'BREACH_LIQUIDATION'
         ELSE NULL
       END) AS close_reason,
       fills.execution_count, fills.executions
  FROM (
    SELECT id, trading_account_id, symbol, side, initial_volume, entry_price, opened_at, closed_at
      FROM positions
     WHERE trading_account_id = $1
       AND status = 'CLOSED'
       AND ($2::text IS NULL OR symbol = $2)
       AND ($3::text IS NULL OR side = $3)
       AND ($4::timestamptz IS NULL OR closed_at >= $4::timestamptz)
       AND ($5::timestamptz IS NULL OR closed_at <= $5::timestamptz)
     ORDER BY closed_at DESC, id DESC
     LIMIT $6 OFFSET $7
  ) p
  CROSS JOIN LATERAL (
    SELECT SUM(e.volume) FILTER (WHERE e.execution_type <> 'OPEN')::text AS closed_volume,
           (SUM(e.volume * e.execution_price) FILTER (WHERE e.execution_type <> 'OPEN')
             / NULLIF(SUM(e.volume) FILTER (WHERE e.execution_type <> 'OPEN'), 0))::text
             AS average_exit_price,
           CASE WHEN COUNT(*) FILTER (WHERE e.execution_type <> 'OPEN') > 0
                      AND COUNT(*) FILTER (WHERE e.execution_type <> 'OPEN') =
                          COUNT(e.gross_realized_pnl) FILTER (WHERE e.execution_type <> 'OPEN')
             THEN SUM(e.gross_realized_pnl) FILTER (WHERE e.execution_type <> 'OPEN')::text
             ELSE NULL END AS gross_realized_pnl,
           CASE WHEN COUNT(*) FILTER (WHERE e.execution_type <> 'OPEN') > 0
                      AND COUNT(*) FILTER (WHERE e.execution_type <> 'OPEN') =
                          COUNT(e.net_realized_pnl) FILTER (WHERE e.execution_type <> 'OPEN')
             THEN SUM(e.net_realized_pnl) FILTER (WHERE e.execution_type <> 'OPEN')::text
             ELSE NULL END AS net_realized_pnl,
           SUM(e.commission)::text AS commission, SUM(e.swap)::text AS swap,
           (ARRAY_AGG(e.execution_type ORDER BY e.executed_at DESC, e.id DESC)
             FILTER (WHERE e.execution_type IN ('CLOSE', 'PARTIAL_CLOSE', 'SL', 'TP', 'LIQUIDATION')))[1]
             AS final_execution_type,
           (ARRAY_AGG(e.close_reason ORDER BY e.executed_at DESC, e.id DESC)
             FILTER (WHERE e.execution_type IN ('CLOSE', 'PARTIAL_CLOSE', 'SL', 'TP', 'LIQUIDATION')))[1]
             AS final_close_reason,
           COUNT(*)::integer AS execution_count,
           COALESCE(JSON_AGG(JSON_BUILD_OBJECT(
             'id', e.id,
             'executionType', e.execution_type,
             'side', e.side,
             'volume', e.volume::text,
             'executionPrice', e.execution_price::text,
             'commission', e.commission::text,
             'swap', e.swap::text,
             'grossRealizedPnl', CASE WHEN e.execution_type = 'OPEN' THEN NULL
                                     ELSE e.gross_realized_pnl::text END,
             'netRealizedPnl', CASE WHEN e.execution_type = 'OPEN' THEN NULL
                                   ELSE e.net_realized_pnl::text END,
             'executedAt', TO_CHAR(e.executed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
           ) ORDER BY e.executed_at ASC, e.id ASC), '[]'::json) AS executions
      FROM trade_executions e
     WHERE e.position_id = p.id
       AND e.trading_account_id = p.trading_account_id
       AND e.execution_type IN ('OPEN', 'CLOSE', 'PARTIAL_CLOSE', 'SL', 'TP', 'LIQUIDATION')
  ) fills
 ORDER BY p.closed_at DESC, p.id DESC`;

export function tradeHistoryParameters(
  accountId: string,
  query: TraderTradeHistoryQuery,
): readonly unknown[] {
  return [
    accountId,
    query.symbol ?? null,
    query.side ?? null,
    query.from ?? null,
    query.to ?? null,
    query.limit + 1,
    query.offset,
  ];
}

function utcTimestamp(value: unknown): string | undefined {
  return value instanceof Date && !Number.isNaN(value.getTime()) ? value.toISOString() : undefined;
}

function mapTrade(row: Readonly<Record<string, unknown>>): TraderCompletedTrade {
  const parsed = tradeSchema.safeParse({
    tradeId: row["id"],
    symbol: row["symbol"],
    side: row["side"],
    initialVolume: row["initial_volume"],
    closedVolume: row["closed_volume"],
    entryPrice: row["entry_price"],
    averageExitPrice: row["average_exit_price"],
    grossRealizedPnl: row["gross_realized_pnl"],
    netRealizedPnl: row["net_realized_pnl"],
    commission: row["commission"],
    swap: row["swap"],
    openedAt: utcTimestamp(row["opened_at"]),
    closedAt: utcTimestamp(row["closed_at"]),
    closeReason: row["close_reason"],
    executionCount: row["execution_count"],
    executions: row["executions"],
  });
  if (!parsed.success || parsed.data.executionCount !== parsed.data.executions.length) {
    // An internal data failure must not be mapped to a public input-validation error.
    throw new Error("Invalid trade history execution evidence");
  }
  return Object.freeze({
    ...parsed.data,
    executions: Object.freeze(parsed.data.executions.map((item) => Object.freeze(item))),
  });
}

export async function readTraderTradeHistory(
  database: DatabaseClient,
  accountId: string,
  query: TraderTradeHistoryQuery,
): Promise<TraderTradeHistory> {
  const result = await database.query(TRADE_HISTORY_SQL, tradeHistoryParameters(accountId, query));
  return Object.freeze({
    trades: Object.freeze(result.rows.slice(0, query.limit).map(mapTrade)),
    pagination: Object.freeze({
      limit: query.limit,
      offset: query.offset,
      hasMore: result.rows.length > query.limit,
    }),
  });
}
