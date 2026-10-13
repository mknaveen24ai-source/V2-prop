import { TRADER_TRADING_API } from "@propfirm/contracts/trading";
import type {
  CanonicalTradingSymbol,
  PlaceTraderOrderRequest,
  TraderAccountContext,
  TraderAccountRiskSnapshot,
  TraderOrder,
  TraderOrderSide,
  TraderOrderStatus,
  TraderOrderType,
  TraderPosition,
  TraderRealtimeTicket,
  TraderSymbolCatalogEntry,
  TraderTradingAccount,
  TraderCompletedTrade,
  TraderTradeExecution,
  TraderTradeExecutionType,
  TraderTradeCloseReason,
  TraderTradeHistory,
  TraderTradeHistoryQuery,
  HistoricalBarInterval,
  TraderHistoricalBars,
  TraderHistoricalBar,
  TraderAnalytics,
  TraderAnalyticsQuery,
  TraderAnalyticsSummary,
  TraderAnalyticsDirectionBreakdown,
  TraderAnalyticsDailyPoint,
  TraderAnalyticsSymbolPerformance,
  TraderAnalyticsDayExtremum,
} from "@propfirm/contracts/trading";
import { ApiClientError, createPublicApiClient, type ApiClient } from "./api-client";

export const CANONICAL_TRADING_SYMBOLS = Object.freeze([
  "EURUSD",
  "GBPUSD",
  "USDJPY",
  "USDCHF",
  "AUDUSD",
  "USDCAD",
  "NZDUSD",
  "EURGBP",
  "EURJPY",
  "GBPJPY",
  "EURCHF",
  "EURCAD",
  "EURAUD",
  "GBPAUD",
  "GBPCAD",
  "GBPCHF",
  "AUDJPY",
  "AUDCAD",
  "CADJPY",
  "CHFJPY",
  "XAUUSD",
  "XAGUSD",
  "US30",
  "US500",
  "NAS100",
  "GER40",
  "UK100",
  "JP225",
  "FRA40",
  "AUS200",
] as const satisfies readonly CanonicalTradingSymbol[]);

const SYMBOLS = new Set<string>(CANONICAL_TRADING_SYMBOLS);
export const HISTORICAL_INTERVALS = Object.freeze([
  "1m",
  "5m",
  "15m",
  "30m",
  "1h",
  "4h",
  "1d",
] as const);
const HISTORICAL_INTERVAL_SET = new Set<string>(HISTORICAL_INTERVALS);
const ORDER_TYPES = new Set<TraderOrderType>(["MARKET", "LIMIT", "STOP"]);
const ORDER_SIDES = new Set<TraderOrderSide>(["BUY", "SELL"]);
const ORDER_STATUSES = new Set<TraderOrderStatus>([
  "PENDING",
  "ACCEPTED",
  "TRIGGERED",
  "FILLED",
  "CANCELLED",
  "REJECTED",
  "EXPIRED",
]);
const ACCOUNT_STATUSES = new Set(["ACTIVE", "LOCKED", "BREACH_PROCESSING"] as const);
const ASSET_CLASSES = new Set(["FOREX", "METAL", "INDEX"] as const);
const PURPOSES = new Set(["CHALLENGE", "FUNDED", "COMPETITION"] as const);
const RISK_AVAILABILITY = new Set(["AVAILABLE", "UNAVAILABLE"] as const);
const POSITION_STATUSES = new Set(["OPEN", "CLOSING"] as const);
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const DECIMAL_PATTERN = /^-?(?:0|[1-9]\d{0,15})(?:\.\d{1,8})?$/;

function invalidResponse(): ApiClientError {
  return new ApiClientError({
    status: 200,
    code: "INVALID_RESPONSE",
    message: "The service returned an invalid response.",
    validation: undefined,
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function record(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw invalidResponse();
  return value;
}

function envelopeData(value: unknown): unknown {
  return record(value)["data"];
}

export function parseHistoricalBars(value: unknown): TraderHistoricalBars {
  const result = record(value);
  const symbol = symbolValue(result["symbol"]);
  const interval = result["interval"];
  if (typeof interval !== "string" || !HISTORICAL_INTERVAL_SET.has(interval))
    throw invalidResponse();
  const source = result["bars"];
  if (!Array.isArray(source)) throw invalidResponse();
  let previous = "";
  let openCount = 0;
  const bars: TraderHistoricalBar[] = source.map((value: unknown, index: number) => {
    const bar = record(value);
    const openTime = stringField(bar, "openTime");
    if (
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(openTime) ||
      !Number.isFinite(Date.parse(openTime)) ||
      new Date(openTime).toISOString() !== openTime ||
      (previous !== "" && openTime <= previous)
    )
      throw invalidResponse();
    previous = openTime;
    const isOpen = bar["isOpen"];
    if (typeof isOpen !== "boolean") throw invalidResponse();
    if (isOpen) {
      openCount += 1;
      if (index !== source.length - 1) throw invalidResponse();
    }
    const open = decimalField(bar, "open");
    const high = decimalField(bar, "high");
    const low = decimalField(bar, "low");
    const close = decimalField(bar, "close");
    if ([open, high, low, close].some((price) => !isPositiveOrderDecimal(price)))
      throw invalidResponse();
    return Object.freeze({
      openTime,
      open,
      high,
      low,
      close,
      isOpen,
    });
  });
  if (openCount > 1) throw invalidResponse();
  return Object.freeze({
    symbol,
    interval: interval as HistoricalBarInterval,
    bars: Object.freeze(bars),
  });
}

export async function getHistoricalBars(
  symbol: CanonicalTradingSymbol,
  interval: HistoricalBarInterval,
  limit: number,
  signal?: AbortSignal,
  client: ApiClient = createPublicApiClient(),
): Promise<TraderHistoricalBars> {
  if (
    !SYMBOLS.has(symbol) ||
    !HISTORICAL_INTERVAL_SET.has(interval) ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 1000
  )
    throw new Error("Invalid history query");
  const parameters = new URLSearchParams({ interval, limit: String(limit) });
  const result = parseHistoricalBars(
    envelopeData(
      await client.request<unknown>(
        `${TRADER_TRADING_API.bars(symbol)}?${parameters.toString()}`,
        signal === undefined ? {} : { signal },
      ),
    ),
  );
  if (result.symbol !== symbol || result.interval !== interval) throw invalidResponse();
  return result;
}

function stringValue(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) throw invalidResponse();
  return value;
}

function stringField(value: Record<string, unknown>, key: string): string {
  return stringValue(value[key]);
}

function nullableStringField(value: Record<string, unknown>, key: string): string | null {
  const field = value[key];
  return field === null ? null : stringValue(field);
}

function nullableNumberField(value: Record<string, unknown>, key: string): number | null {
  const field = value[key];
  if (field === null) return null;
  if (typeof field !== "number" || !Number.isSafeInteger(field) || field < 1) {
    throw invalidResponse();
  }
  return field;
}

function enumValue<Value extends string>(value: unknown, values: ReadonlySet<Value>): Value {
  if (typeof value !== "string" || !values.has(value as Value)) throw invalidResponse();
  return value as Value;
}

function decimalField(value: Record<string, unknown>, key: string): string {
  const field = stringField(value, key);
  if (!DECIMAL_PATTERN.test(field)) throw invalidResponse();
  return field;
}

function nullableDecimalField(value: Record<string, unknown>, key: string): string | null {
  const field = value[key];
  if (field === null) return null;
  const parsed = stringValue(field);
  if (!DECIMAL_PATTERN.test(parsed)) throw invalidResponse();
  return parsed;
}

function symbolValue(value: unknown): CanonicalTradingSymbol {
  const symbol = stringValue(value);
  if (!SYMBOLS.has(symbol)) throw invalidResponse();
  return symbol as CanonicalTradingSymbol;
}

function orderTypeValue(value: unknown): TraderOrderType {
  return enumValue(value, ORDER_TYPES);
}

function parseOrderTypes(value: unknown): readonly TraderOrderType[] {
  if (!Array.isArray(value)) throw invalidResponse();
  return Object.freeze(value.map(orderTypeValue));
}

function parseAccountContext(value: unknown): TraderAccountContext {
  const context = record(value);
  const kind = enumValue(context["kind"], PURPOSES);
  if (kind === "CHALLENGE") {
    return Object.freeze({
      kind,
      challengeId: nullableStringField(context, "challengeId"),
      challengeType: nullableStringField(context, "challengeType"),
      challengeStatus: nullableStringField(context, "challengeStatus"),
      phaseNumber: nullableNumberField(context, "phaseNumber"),
      attemptNumber: nullableNumberField(context, "attemptNumber"),
    });
  }
  if (kind === "FUNDED") {
    return Object.freeze({
      kind,
      fundedAccountId: nullableStringField(context, "fundedAccountId"),
      mode: nullableStringField(context, "mode"),
      status: nullableStringField(context, "status"),
      fundedSize: nullableDecimalField(context, "fundedSize"),
    });
  }
  return Object.freeze({ kind: "COMPETITION" });
}

export function parseTradingAccount(value: unknown): TraderTradingAccount {
  const account = record(value);
  const capabilities = record(account["capabilities"]);
  if (
    capabilities["cancelPendingOrder"] !== true ||
    capabilities["closePosition"] !== true ||
    capabilities["partialClose"] !== true
  ) {
    throw invalidResponse();
  }
  return Object.freeze({
    publicAccountId: stringField(account, "publicAccountId"),
    purpose: enumValue(account["purpose"], PURPOSES),
    status: stringField(account, "status"),
    currency: stringField(account, "currency"),
    accountSize: decimalField(account, "accountSize"),
    context: parseAccountContext(account["context"]),
    capabilities: Object.freeze({
      orderTypes: parseOrderTypes(capabilities["orderTypes"]),
      cancelPendingOrder: true,
      closePosition: true,
      partialClose: true,
    }),
  });
}

export function parseSymbolCatalogEntry(value: unknown): TraderSymbolCatalogEntry {
  const item = record(value);
  const digits = item["digits"];
  const tickSize = item["tickSize"];
  // Prices use at most eight fractional places in the existing trading contract.
  if (typeof digits !== "number" || !Number.isInteger(digits) || digits < 0 || digits > 8)
    throw invalidResponse();
  if (
    typeof tickSize !== "string" ||
    !DECIMAL_PATTERN.test(tickSize) ||
    tickSize.startsWith("-") ||
    !/[1-9]/.test(tickSize) ||
    (tickSize.split(".")[1] ?? "").replace(/0+$/, "").length > digits
  )
    throw invalidResponse();
  const enabled = item["enabled"];
  if (typeof enabled !== "boolean") throw invalidResponse();
  return Object.freeze({
    symbol: symbolValue(item["symbol"]),
    digits,
    tickSize,
    assetClass: enumValue(item["assetClass"], ASSET_CLASSES),
    enabled,
    orderTypes: parseOrderTypes(item["orderTypes"]),
  });
}

export function parseAccountRiskSnapshot(value: unknown): TraderAccountRiskSnapshot {
  const snapshot = record(value);
  const currency = stringField(snapshot, "currency");
  if (currency !== "USD") throw invalidResponse();
  return Object.freeze({
    publicAccountId: stringField(snapshot, "publicAccountId"),
    purpose: enumValue(snapshot["purpose"], PURPOSES),
    status: enumValue(snapshot["status"], ACCOUNT_STATUSES),
    currency,
    accountSize: decimalField(snapshot, "accountSize"),
    balance: decimalField(snapshot, "balance"),
    realizedPnl: decimalField(snapshot, "realizedPnl"),
    riskAvailability: enumValue(snapshot["riskAvailability"], RISK_AVAILABILITY),
    riskAsOf: nullableStringField(snapshot, "riskAsOf"),
    equity: nullableDecimalField(snapshot, "equity"),
    floatingPnl: nullableDecimalField(snapshot, "floatingPnl"),
    usedMargin: nullableDecimalField(snapshot, "usedMargin"),
    freeMargin: nullableDecimalField(snapshot, "freeMargin"),
  });
}

export function parseTraderOrder(value: unknown): TraderOrder {
  const order = record(value);
  return Object.freeze({
    id: stringField(order, "id"),
    clientCommandId: stringField(order, "clientCommandId"),
    orderType: orderTypeValue(order["orderType"]),
    side: enumValue(order["side"], ORDER_SIDES),
    symbol: symbolValue(order["symbol"]),
    requestedVolume: decimalField(order, "requestedVolume"),
    requestedPrice: nullableDecimalField(order, "requestedPrice"),
    stopLoss: nullableDecimalField(order, "stopLoss"),
    takeProfit: nullableDecimalField(order, "takeProfit"),
    status: enumValue(order["status"], ORDER_STATUSES),
    createdAt: stringField(order, "createdAt"),
    activatedAt: nullableStringField(order, "activatedAt"),
    triggeredAt: nullableStringField(order, "triggeredAt"),
    filledAt: nullableStringField(order, "filledAt"),
    cancelledAt: nullableStringField(order, "cancelledAt"),
    rejectedAt: nullableStringField(order, "rejectedAt"),
    rejectionCode: nullableStringField(order, "rejectionCode"),
    version: stringField(order, "version"),
  });
}

export function parseTraderPosition(value: unknown): TraderPosition {
  const position = record(value);
  return Object.freeze({
    id: stringField(position, "id"),
    symbol: symbolValue(position["symbol"]),
    side: enumValue(position["side"], ORDER_SIDES),
    initialVolume: decimalField(position, "initialVolume"),
    openVolume: decimalField(position, "openVolume"),
    entryPrice: decimalField(position, "entryPrice"),
    requiredMargin: nullableDecimalField(position, "requiredMargin"),
    stopLoss: nullableDecimalField(position, "stopLoss"),
    takeProfit: nullableDecimalField(position, "takeProfit"),
    openedAt: stringField(position, "openedAt"),
    status: enumValue(position["status"], POSITION_STATUSES),
    version: stringField(position, "version"),
  });
}

const TRADE_EXECUTION_TYPES = new Set<TraderTradeExecutionType>([
  "OPEN",
  "CLOSE",
  "PARTIAL_CLOSE",
  "SL",
  "TP",
  "LIQUIDATION",
]);
const TRADE_CLOSE_REASONS = new Set<TraderTradeCloseReason>([
  "MANUAL",
  "STOP_LOSS",
  "TAKE_PROFIT",
  "BREACH_LIQUIDATION",
  "NEWS_WINDOW",
  "COMPETITION_END",
  "FRIDAY_SESSION_CLOSE",
]);

function historyRecord(value: unknown, keys: readonly string[]): Record<string, unknown> {
  const result = record(value);
  if (Object.keys(result).some((key) => !keys.includes(key))) throw invalidResponse();
  return result;
}

function historyDecimal(value: unknown): string {
  // SUM can exceed numeric(24,8); the weighted exit price can have more than 8 decimals.
  const result = stringValue(value);
  if (result.length > 128 || !/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(result)) throw invalidResponse();
  return result;
}

function nullableHistoryDecimal(value: unknown): string | null {
  return value === null ? null : historyDecimal(value);
}

function historyTimestamp(value: unknown): string {
  const result = stringValue(value);
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(result) ||
    !Number.isFinite(Date.parse(result)) ||
    new Date(result).toISOString() !== result
  ) {
    throw invalidResponse();
  }
  return result;
}

function historyInteger(value: unknown, minimum: number, maximum: number): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < minimum ||
    value > maximum
  ) {
    throw invalidResponse();
  }
  return value;
}

function parseTradeExecution(value: unknown): TraderTradeExecution {
  const item = historyRecord(value, [
    "id",
    "executionType",
    "side",
    "volume",
    "executionPrice",
    "commission",
    "swap",
    "grossRealizedPnl",
    "netRealizedPnl",
    "executedAt",
  ]);
  const executionType = enumValue(item["executionType"], TRADE_EXECUTION_TYPES);
  const grossRealizedPnl = nullableHistoryDecimal(item["grossRealizedPnl"]);
  const netRealizedPnl = nullableHistoryDecimal(item["netRealizedPnl"]);
  if (executionType === "OPEN" && (grossRealizedPnl !== null || netRealizedPnl !== null))
    throw invalidResponse();
  return Object.freeze({
    id: stringField(item, "id"),
    executionType,
    side: enumValue(item["side"], ORDER_SIDES),
    volume: historyDecimal(item["volume"]),
    executionPrice: historyDecimal(item["executionPrice"]),
    commission: historyDecimal(item["commission"]),
    swap: historyDecimal(item["swap"]),
    grossRealizedPnl,
    netRealizedPnl,
    executedAt: historyTimestamp(item["executedAt"]),
  });
}

function parseCompletedTrade(value: unknown): TraderCompletedTrade {
  const item = historyRecord(value, [
    "tradeId",
    "symbol",
    "side",
    "initialVolume",
    "closedVolume",
    "entryPrice",
    "averageExitPrice",
    "grossRealizedPnl",
    "netRealizedPnl",
    "commission",
    "swap",
    "openedAt",
    "closedAt",
    "closeReason",
    "executionCount",
    "executions",
  ]);
  const executions = parseArray(item["executions"], parseTradeExecution);
  const executionCount = historyInteger(item["executionCount"], 0, Number.MAX_SAFE_INTEGER);
  if (executions.length !== executionCount) throw invalidResponse();
  return Object.freeze({
    tradeId: stringField(item, "tradeId"),
    symbol: symbolValue(item["symbol"]),
    side: enumValue(item["side"], ORDER_SIDES),
    initialVolume: historyDecimal(item["initialVolume"]),
    closedVolume: nullableHistoryDecimal(item["closedVolume"]),
    entryPrice: historyDecimal(item["entryPrice"]),
    averageExitPrice: nullableHistoryDecimal(item["averageExitPrice"]),
    grossRealizedPnl: nullableHistoryDecimal(item["grossRealizedPnl"]),
    netRealizedPnl: nullableHistoryDecimal(item["netRealizedPnl"]),
    commission: nullableHistoryDecimal(item["commission"]),
    swap: nullableHistoryDecimal(item["swap"]),
    openedAt: historyTimestamp(item["openedAt"]),
    closedAt: historyTimestamp(item["closedAt"]),
    closeReason:
      item["closeReason"] === null ? null : enumValue(item["closeReason"], TRADE_CLOSE_REASONS),
    executionCount,
    executions,
  });
}

export function parseTraderTradeHistory(value: unknown): TraderTradeHistory {
  const result = historyRecord(value, ["trades", "pagination"]);
  const pagination = historyRecord(result["pagination"], ["limit", "offset", "hasMore"]);
  const limit = historyInteger(pagination["limit"], 1, 100);
  const offset = historyInteger(pagination["offset"], 0, 100_000);
  const hasMore = pagination["hasMore"];
  const trades = parseArray(result["trades"], parseCompletedTrade);
  if (
    typeof hasMore !== "boolean" ||
    trades.length > limit ||
    (hasMore && trades.length !== limit)
  ) {
    throw invalidResponse();
  }
  return Object.freeze({ trades, pagination: Object.freeze({ limit, offset, hasMore }) });
}

export async function listTraderTradeHistory(
  publicAccountId: string,
  options: Readonly<Partial<TraderTradeHistoryQuery> & { signal?: AbortSignal }> = {},
  client: ApiClient = createPublicApiClient(),
): Promise<TraderTradeHistory> {
  const limit = options.limit ?? 25;
  const offset = options.offset ?? 0;
  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 100 ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset > 100_000 ||
    (options.symbol !== undefined && !SYMBOLS.has(options.symbol)) ||
    (options.side !== undefined && !ORDER_SIDES.has(options.side))
  ) {
    throw new Error("Invalid trade history query");
  }
  const parameters = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  if (options.symbol !== undefined) parameters.set("symbol", options.symbol);
  if (options.side !== undefined) parameters.set("side", options.side);
  if (options.from !== undefined) parameters.set("from", options.from);
  if (options.to !== undefined) parameters.set("to", options.to);
  const result = parseTraderTradeHistory(
    envelopeData(
      await client.request<unknown>(
        `${TRADER_TRADING_API.tradeHistory(publicAccountId)}?${parameters.toString()}`,
        options.signal === undefined ? {} : { signal: options.signal },
      ),
    ),
  );
  if (result.pagination.limit !== limit || result.pagination.offset !== offset)
    throw invalidResponse();
  return result;
}

function analyticsDate(value: unknown): string {
  const date = stringValue(value);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !Number.isFinite(Date.parse(`${date}T00:00:00.000Z`)) ||
    new Date(`${date}T00:00:00.000Z`).toISOString().slice(0, 10) !== date
  )
    throw invalidResponse();
  return date;
}

function analyticsCount(value: unknown): number {
  return historyInteger(value, 0, Number.MAX_SAFE_INTEGER);
}

export function parseTraderAnalyticsDayExtremum(value: unknown): TraderAnalyticsDayExtremum {
  const item = historyRecord(value, ["date", "netRealizedPnl"]);
  return Object.freeze({
    date: analyticsDate(item["date"]),
    netRealizedPnl: historyDecimal(item["netRealizedPnl"]),
  });
}

export function parseTraderAnalyticsSummary(value: unknown): TraderAnalyticsSummary {
  const item = historyRecord(value, [
    "netRealizedPnl",
    "grossRealizedPnl",
    "totalCommission",
    "totalSwap",
    "totalClosedTrades",
    "winningTrades",
    "losingTrades",
    "breakevenTrades",
    "winRate",
    "averageWin",
    "averageLoss",
    "largestWin",
    "largestLoss",
    "profitFactor",
    "expectancy",
    "averageTradePnl",
    "averageHoldingDurationSeconds",
    "bestTradingDay",
    "worstTradingDay",
  ]);
  return Object.freeze({
    netRealizedPnl: historyDecimal(item["netRealizedPnl"]),
    grossRealizedPnl: nullableHistoryDecimal(item["grossRealizedPnl"]),
    totalCommission: historyDecimal(item["totalCommission"]),
    totalSwap: historyDecimal(item["totalSwap"]),
    totalClosedTrades: analyticsCount(item["totalClosedTrades"]),
    winningTrades: analyticsCount(item["winningTrades"]),
    losingTrades: analyticsCount(item["losingTrades"]),
    breakevenTrades: analyticsCount(item["breakevenTrades"]),
    winRate: nullableHistoryDecimal(item["winRate"]),
    averageWin: nullableHistoryDecimal(item["averageWin"]),
    averageLoss: nullableHistoryDecimal(item["averageLoss"]),
    largestWin: nullableHistoryDecimal(item["largestWin"]),
    largestLoss: nullableHistoryDecimal(item["largestLoss"]),
    profitFactor: nullableHistoryDecimal(item["profitFactor"]),
    expectancy: nullableHistoryDecimal(item["expectancy"]),
    averageTradePnl: nullableHistoryDecimal(item["averageTradePnl"]),
    averageHoldingDurationSeconds:
      item["averageHoldingDurationSeconds"] === null
        ? null
        : analyticsCount(item["averageHoldingDurationSeconds"]),
    bestTradingDay:
      item["bestTradingDay"] === null
        ? null
        : parseTraderAnalyticsDayExtremum(item["bestTradingDay"]),
    worstTradingDay:
      item["worstTradingDay"] === null
        ? null
        : parseTraderAnalyticsDayExtremum(item["worstTradingDay"]),
  });
}

export function parseTraderAnalyticsDirectionBreakdown(
  value: unknown,
): TraderAnalyticsDirectionBreakdown {
  const item = historyRecord(value, [
    "longTrades",
    "shortTrades",
    "longPnl",
    "shortPnl",
    "longWinRate",
    "shortWinRate",
  ]);
  return Object.freeze({
    longTrades: analyticsCount(item["longTrades"]),
    shortTrades: analyticsCount(item["shortTrades"]),
    longPnl: historyDecimal(item["longPnl"]),
    shortPnl: historyDecimal(item["shortPnl"]),
    longWinRate: nullableHistoryDecimal(item["longWinRate"]),
    shortWinRate: nullableHistoryDecimal(item["shortWinRate"]),
  });
}

export function parseTraderAnalyticsDailyPoint(value: unknown): TraderAnalyticsDailyPoint {
  const item = historyRecord(value, [
    "date",
    "netRealizedPnl",
    "grossRealizedPnl",
    "tradeCount",
    "winningTrades",
    "losingTrades",
    "breakevenTrades",
  ]);
  return Object.freeze({
    date: analyticsDate(item["date"]),
    netRealizedPnl: historyDecimal(item["netRealizedPnl"]),
    grossRealizedPnl: nullableHistoryDecimal(item["grossRealizedPnl"]),
    tradeCount: analyticsCount(item["tradeCount"]),
    winningTrades: analyticsCount(item["winningTrades"]),
    losingTrades: analyticsCount(item["losingTrades"]),
    breakevenTrades: analyticsCount(item["breakevenTrades"]),
  });
}

export function parseTraderAnalyticsSymbolPerformance(
  value: unknown,
): TraderAnalyticsSymbolPerformance {
  const item = historyRecord(value, [
    "symbol",
    "tradeCount",
    "winningTrades",
    "losingTrades",
    "breakevenTrades",
    "netRealizedPnl",
    "grossRealizedPnl",
    "winRate",
    "averageTradePnl",
    "totalVolume",
  ]);
  return Object.freeze({
    symbol: symbolValue(item["symbol"]),
    tradeCount: analyticsCount(item["tradeCount"]),
    winningTrades: analyticsCount(item["winningTrades"]),
    losingTrades: analyticsCount(item["losingTrades"]),
    breakevenTrades: analyticsCount(item["breakevenTrades"]),
    netRealizedPnl: historyDecimal(item["netRealizedPnl"]),
    grossRealizedPnl: nullableHistoryDecimal(item["grossRealizedPnl"]),
    winRate: historyDecimal(item["winRate"]),
    averageTradePnl: historyDecimal(item["averageTradePnl"]),
    totalVolume: historyDecimal(item["totalVolume"]),
  });
}

export function parseTraderAnalytics(value: unknown): TraderAnalytics {
  const item = historyRecord(value, ["summary", "direction", "daily", "symbols"]);
  const daily = parseArray(item["daily"], parseTraderAnalyticsDailyPoint);
  const symbols = parseArray(item["symbols"], parseTraderAnalyticsSymbolPerformance);
  if (
    daily.some((point, index) => index > 0 && point.date <= daily[index - 1]!.date) ||
    new Set(symbols.map((point) => point.symbol)).size !== symbols.length
  )
    throw invalidResponse();
  return Object.freeze({
    summary: parseTraderAnalyticsSummary(item["summary"]),
    direction: parseTraderAnalyticsDirectionBreakdown(item["direction"]),
    daily,
    symbols,
  });
}

export async function getTraderAnalytics(
  publicAccountId: string,
  options: Readonly<TraderAnalyticsQuery & { signal?: AbortSignal }> = {},
  client: ApiClient = createPublicApiClient(),
): Promise<TraderAnalytics> {
  const parameters = new URLSearchParams();
  if (options.symbol !== undefined) {
    if (!SYMBOLS.has(options.symbol)) throw new Error("Invalid analytics symbol");
    parameters.set("symbol", options.symbol);
  }
  for (const key of ["from", "to"] as const) {
    const value = options[key];
    if (value === undefined) continue;
    if (
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) ||
      !Number.isFinite(Date.parse(value))
    )
      throw new Error("Invalid analytics date");
    analyticsDate(value.slice(0, 10));
    parameters.set(key, value);
  }
  if (
    options.from !== undefined &&
    options.to !== undefined &&
    Date.parse(options.from) > Date.parse(options.to)
  )
    throw new Error("Invalid analytics date range");
  const query = parameters.size === 0 ? "" : `?${parameters.toString()}`;
  return parseTraderAnalytics(
    envelopeData(
      await client.request<unknown>(
        `${TRADER_TRADING_API.analytics(publicAccountId)}${query}`,
        options.signal === undefined ? {} : { signal: options.signal },
      ),
    ),
  );
}

export function parseRealtimeTicket(value: unknown): TraderRealtimeTicket {
  const ticket = record(value);
  const expiresIn = ticket["expiresIn"];
  if (typeof expiresIn !== "number" || !Number.isSafeInteger(expiresIn) || expiresIn < 1) {
    throw invalidResponse();
  }
  return Object.freeze({ ticket: stringField(ticket, "ticket"), expiresIn });
}

function parseArray<Item>(value: unknown, parser: (entry: unknown) => Item): readonly Item[] {
  if (!Array.isArray(value)) throw invalidResponse();
  return Object.freeze(value.map(parser));
}

export function isPositiveOrderDecimal(value: string): boolean {
  if (value !== value.trim() || !DECIMAL_PATTERN.test(value) || value.startsWith("-")) return false;
  return value
    .replace(".", "")
    .split("")
    .some((digit) => digit !== "0");
}

export async function listTradingAccounts(
  client: ApiClient = createPublicApiClient(),
): Promise<readonly TraderTradingAccount[]> {
  return parseArray(
    envelopeData(await client.request<unknown>(TRADER_TRADING_API.accounts)),
    parseTradingAccount,
  );
}

export async function listTradingSymbols(
  client: ApiClient = createPublicApiClient(),
): Promise<readonly TraderSymbolCatalogEntry[]> {
  return parseArray(
    envelopeData(await client.request<unknown>(TRADER_TRADING_API.symbols)),
    parseSymbolCatalogEntry,
  );
}

export async function getTradingAccountSnapshot(
  publicAccountId: string,
  client: ApiClient = createPublicApiClient(),
  signal?: AbortSignal,
): Promise<TraderAccountRiskSnapshot> {
  return parseAccountRiskSnapshot(
    envelopeData(
      await client.request<unknown>(TRADER_TRADING_API.snapshot(publicAccountId), {
        ...(signal === undefined ? {} : { signal }),
      }),
    ),
  );
}

export async function listTraderOrders(
  publicAccountId: string,
  options: Readonly<{ limit?: number; status?: TraderOrderStatus; signal?: AbortSignal }> = {},
  client: ApiClient = createPublicApiClient(),
): Promise<readonly TraderOrder[]> {
  if (
    options.limit !== undefined &&
    (!Number.isSafeInteger(options.limit) || options.limit < 1 || options.limit > 200)
  ) {
    throw new Error("limit must be an integer from 1 through 200");
  }
  const parameters = new URLSearchParams();
  parameters.set("limit", String(options.limit ?? 100));
  if (options.status !== undefined) parameters.set("status", options.status);
  return parseArray(
    envelopeData(
      await client.request<unknown>(
        `${TRADER_TRADING_API.orders(publicAccountId)}?${parameters.toString()}`,
        options.signal === undefined ? {} : { signal: options.signal },
      ),
    ),
    parseTraderOrder,
  );
}

export async function listTraderPositions(
  publicAccountId: string,
  client: ApiClient = createPublicApiClient(),
  signal?: AbortSignal,
): Promise<readonly TraderPosition[]> {
  return parseArray(
    envelopeData(
      await client.request<unknown>(TRADER_TRADING_API.positions(publicAccountId), {
        ...(signal === undefined ? {} : { signal }),
      }),
    ),
    parseTraderPosition,
  );
}

export async function placeTraderOrder(
  publicAccountId: string,
  input: PlaceTraderOrderRequest,
  idempotencyKey: string,
  client: ApiClient = createPublicApiClient(),
): Promise<TraderOrder> {
  if (!IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
    throw new Error("A valid Idempotency-Key is required");
  }
  if (!isPositiveOrderDecimal(input.requestedVolume)) {
    throw new Error("requestedVolume must be a positive canonical decimal string");
  }
  if (input.orderType !== "MARKET" && input.requestedPrice === undefined) {
    throw new Error("requestedPrice is required for LIMIT and STOP orders");
  }
  if (input.orderType !== "MARKET" && !isPositiveOrderDecimal(input.requestedPrice ?? "")) {
    throw new Error("requestedPrice must be a positive canonical decimal string");
  }
  if (input.stopLoss !== undefined && !isPositiveOrderDecimal(input.stopLoss)) {
    throw new Error("stopLoss must be a positive canonical decimal string");
  }
  if (input.takeProfit !== undefined && !isPositiveOrderDecimal(input.takeProfit)) {
    throw new Error("takeProfit must be a positive canonical decimal string");
  }
  const body: PlaceTraderOrderRequest = {
    orderType: input.orderType,
    side: input.side,
    symbol: input.symbol,
    requestedVolume: input.requestedVolume,
    ...(input.orderType === "MARKET" ? {} : { requestedPrice: input.requestedPrice }),
    ...(input.stopLoss === undefined ? {} : { stopLoss: input.stopLoss }),
    ...(input.takeProfit === undefined ? {} : { takeProfit: input.takeProfit }),
  };
  return parseTraderOrder(
    envelopeData(
      await client.request<unknown>(TRADER_TRADING_API.orders(publicAccountId), {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey },
        json: body,
      }),
    ),
  );
}

export async function cancelTraderOrder(
  publicAccountId: string,
  orderId: string,
  client: ApiClient = createPublicApiClient(),
): Promise<TraderOrder> {
  return parseTraderOrder(
    envelopeData(
      await client.request<unknown>(TRADER_TRADING_API.cancelOrder(publicAccountId, orderId), {
        method: "POST",
      }),
    ),
  );
}

/** Validation only; execution and remaining volume are authoritative on the Engine. */
export function validatePositionCloseVolume(volume: string, openVolume: string): string | null {
  if (!isPositiveOrderDecimal(volume)) {
    return "Enter a positive decimal with up to 16 integer and 8 fractional digits.";
  }
  if (!isPositiveOrderDecimal(openVolume)) return "The position has no valid open volume.";
  const units = (value: string): bigint => {
    const [integer = "0", fraction = ""] = value.split(".");
    return BigInt(integer + fraction.padEnd(8, "0"));
  };
  return units(volume) > units(openVolume)
    ? "Close volume must not exceed the current open volume."
    : null;
}

export interface TraderPositionCloseResult {
  readonly executionId: string;
  readonly positionId: string;
  readonly closedVolume: string;
  readonly remainingVolume: string;
  readonly positionVersion: string;
  readonly replayed: boolean;
}

export async function closeTraderPosition(
  publicAccountId: string,
  positionId: string,
  volume: string,
  idempotencyKey: string,
  client: ApiClient = createPublicApiClient(),
): Promise<TraderPositionCloseResult> {
  if (!IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
    throw new Error("A valid Idempotency-Key is required");
  }
  if (!isPositiveOrderDecimal(volume)) {
    throw new Error("volume must be a positive canonical decimal string");
  }
  const result = record(
    envelopeData(
      await client.request<unknown>(TRADER_TRADING_API.closePosition(publicAccountId, positionId), {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey },
        json: { volume },
      }),
    ),
  );
  if (result["positionId"] !== positionId || typeof result["replayed"] !== "boolean") {
    throw invalidResponse();
  }
  return Object.freeze({
    executionId: stringField(result, "executionId"),
    positionId,
    closedVolume: decimalField(result, "closedVolume"),
    remainingVolume: decimalField(result, "remainingVolume"),
    positionVersion: stringField(result, "positionVersion"),
    replayed: result["replayed"],
  });
}

export async function issueRealtimeTicket(
  client: ApiClient = createPublicApiClient(),
): Promise<TraderRealtimeTicket> {
  return parseRealtimeTicket(
    envelopeData(
      await client.request<unknown>(TRADER_TRADING_API.realtimeTicket, { method: "POST" }),
    ),
  );
}

export async function modifyTraderProtection(
  accountId: string,
  positionId: string,
  levels: { stopLoss?: string | null; takeProfit?: string | null },
  idempotencyKey: string,
  client: ApiClient = createPublicApiClient(),
): Promise<void> {
  if (!IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey) || Object.keys(levels).length === 0)
    throw new Error("Supply protection levels and a command key");
  for (const value of Object.values(levels))
    if (value !== null && !isPositiveOrderDecimal(value))
      throw new Error("Protection prices must be positive canonical decimal strings");
  const result = record(
    envelopeData(
      await client.request<unknown>(TRADER_TRADING_API.modifyProtection(accountId, positionId), {
        method: "PATCH",
        headers: { "Idempotency-Key": idempotencyKey },
        json: levels,
      }),
    ),
  );
  if (result["positionId"] !== positionId || typeof result["replayed"] !== "boolean")
    throw invalidResponse();
  nullableDecimalField(result, "stopLoss");
  nullableDecimalField(result, "takeProfit");
  stringField(result, "positionVersion");
}
