import type { AccountLifecycleResult } from "../account-lifecycle/index.js";

export type CanonicalTradingSymbol =
  | "EURUSD"
  | "GBPUSD"
  | "USDJPY"
  | "USDCHF"
  | "AUDUSD"
  | "USDCAD"
  | "NZDUSD"
  | "EURGBP"
  | "EURJPY"
  | "GBPJPY"
  | "EURCHF"
  | "EURCAD"
  | "EURAUD"
  | "GBPAUD"
  | "GBPCAD"
  | "GBPCHF"
  | "AUDJPY"
  | "AUDCAD"
  | "CADJPY"
  | "CHFJPY"
  | "XAUUSD"
  | "XAGUSD"
  | "US30"
  | "US500"
  | "NAS100"
  | "GER40"
  | "UK100"
  | "JP225"
  | "FRA40"
  | "AUS200";

export type HistoricalBarInterval = "1m" | "5m" | "15m" | "30m" | "1h" | "4h" | "1d";

export interface TraderHistoricalBar {
  readonly openTime: string;
  readonly open: string;
  readonly high: string;
  readonly low: string;
  readonly close: string;
  readonly isOpen: boolean;
}

export interface TraderHistoricalBars {
  readonly symbol: CanonicalTradingSymbol;
  readonly interval: HistoricalBarInterval;
  readonly bars: readonly TraderHistoricalBar[];
}

export type TraderOrderType = "MARKET" | "LIMIT" | "STOP";
export type TraderOrderSide = "BUY" | "SELL";
export type TraderOrderStatus =
  "PENDING" | "ACCEPTED" | "TRIGGERED" | "FILLED" | "CANCELLED" | "REJECTED" | "EXPIRED";

export interface PlaceTraderOrderRequest {
  readonly orderType: TraderOrderType;
  readonly side: TraderOrderSide;
  readonly symbol: CanonicalTradingSymbol;
  /** Canonical positive decimal string. */
  readonly requestedVolume: string;
  /** Required only for LIMIT and STOP. */
  readonly requestedPrice?: string;
  readonly stopLoss?: string;
  readonly takeProfit?: string;
}

export interface TraderOrder {
  readonly id: string;
  readonly clientCommandId: string;
  readonly orderType: TraderOrderType;
  readonly side: TraderOrderSide;
  readonly symbol: CanonicalTradingSymbol;
  readonly requestedVolume: string;
  readonly requestedPrice: string | null;
  readonly stopLoss: string | null;
  readonly takeProfit: string | null;
  readonly status: TraderOrderStatus;
  readonly createdAt: string;
  readonly activatedAt: string | null;
  readonly triggeredAt: string | null;
  readonly filledAt: string | null;
  readonly cancelledAt: string | null;
  readonly rejectedAt: string | null;
  readonly rejectionCode: string | null;
  readonly version: string;
}

export interface TraderPosition {
  readonly id: string;
  readonly symbol: CanonicalTradingSymbol;
  readonly side: TraderOrderSide;
  readonly initialVolume: string;
  readonly openVolume: string;
  readonly entryPrice: string;
  readonly requiredMargin: string | null;
  readonly stopLoss: string | null;
  readonly takeProfit: string | null;
  readonly openedAt: string;
  readonly status: "OPEN" | "CLOSING";
  readonly version: string;
}

export type TraderTradeExecutionType =
  "OPEN" | "CLOSE" | "PARTIAL_CLOSE" | "SL" | "TP" | "LIQUIDATION";
/** Equal to the 0062 `trade_executions_close_reason_check` set (parity-tested). */
export const TRADER_TRADE_CLOSE_REASONS = [
  "MANUAL",
  "STOP_LOSS",
  "TAKE_PROFIT",
  "BREACH_LIQUIDATION",
  "NEWS_WINDOW",
  "COMPETITION_END",
  "FRIDAY_SESSION_CLOSE",
  "SUBSCRIPTION_EXPIRY",
  "EVALUATION_QUALIFICATION",
  "ACCOUNT_TERMINATION",
] as const;
export type TraderTradeCloseReason = (typeof TRADER_TRADE_CLOSE_REASONS)[number];

export interface TraderTradeHistoryQuery {
  readonly limit: number;
  readonly offset: number;
  readonly symbol?: CanonicalTradingSymbol;
  readonly side?: TraderOrderSide;
  /** Inclusive bounds on the position's closedAt, with an explicit timezone. */
  readonly from?: string;
  readonly to?: string;
}

export interface TraderTradeExecution {
  readonly id: string;
  readonly executionType: TraderTradeExecutionType;
  readonly side: TraderOrderSide;
  readonly volume: string;
  readonly executionPrice: string;
  readonly commission: string;
  readonly swap: string;
  readonly grossRealizedPnl: string | null;
  readonly netRealizedPnl: string | null;
  readonly executedAt: string;
}

/** One CLOSED position, with its immutable financial fills in execution order. */
export interface TraderCompletedTrade {
  readonly tradeId: string;
  readonly symbol: CanonicalTradingSymbol;
  readonly side: TraderOrderSide;
  readonly initialVolume: string;
  readonly closedVolume: string | null;
  readonly entryPrice: string;
  readonly averageExitPrice: string | null;
  /** Incomplete legacy execution evidence is unavailable, never substituted with zero. */
  readonly grossRealizedPnl: string | null;
  readonly netRealizedPnl: string | null;
  /** Total costs across OPEN and closing fills; net PnL already includes allocated costs. */
  readonly commission: string | null;
  readonly swap: string | null;
  readonly openedAt: string;
  readonly closedAt: string;
  readonly closeReason: TraderTradeCloseReason | null;
  readonly executionCount: number;
  readonly executions: readonly TraderTradeExecution[];
}

export interface TraderTradeHistory {
  readonly trades: readonly TraderCompletedTrade[];
  readonly pagination: Readonly<{ limit: number; offset: number; hasMore: boolean }>;
}

export interface TraderAnalyticsQuery {
  readonly symbol?: CanonicalTradingSymbol;
  /** Inclusive bounds on the position's closedAt, with an explicit timezone. */
  readonly from?: string;
  readonly to?: string;
}

export interface TraderAnalyticsDayExtremum {
  /** UTC calendar date in YYYY-MM-DD format. */
  readonly date: string;
  readonly netRealizedPnl: string;
}

export interface TraderAnalyticsSummary {
  readonly netRealizedPnl: string;
  /** Null when any selected trade has incomplete legacy gross PnL evidence. */
  readonly grossRealizedPnl: string | null;
  readonly totalCommission: string;
  readonly totalSwap: string;
  readonly totalClosedTrades: number;
  readonly winningTrades: number;
  readonly losingTrades: number;
  readonly breakevenTrades: number;
  /** Percentage on a 0-100 scale, including breakeven trades in the denominator. */
  readonly winRate: string | null;
  readonly averageWin: string | null;
  /** Signed negative average. */
  readonly averageLoss: string | null;
  readonly largestWin: string | null;
  readonly largestLoss: string | null;
  readonly profitFactor: string | null;
  /** V1 expectancy and averageTradePnl both mean AVG(net PnL per closed position). */
  readonly expectancy: string | null;
  readonly averageTradePnl: string | null;
  /** Mean closedAt - openedAt, rounded to the nearest whole second in PostgreSQL. */
  readonly averageHoldingDurationSeconds: number | null;
  readonly bestTradingDay: TraderAnalyticsDayExtremum | null;
  readonly worstTradingDay: TraderAnalyticsDayExtremum | null;
}

export interface TraderAnalyticsDirectionBreakdown {
  readonly longTrades: number;
  readonly shortTrades: number;
  readonly longPnl: string;
  readonly shortPnl: string;
  readonly longWinRate: string | null;
  readonly shortWinRate: string | null;
}

export interface TraderAnalyticsDailyPoint {
  readonly date: string;
  readonly netRealizedPnl: string;
  readonly grossRealizedPnl: string | null;
  readonly tradeCount: number;
  readonly winningTrades: number;
  readonly losingTrades: number;
  readonly breakevenTrades: number;
}

export interface TraderAnalyticsSymbolPerformance {
  readonly symbol: CanonicalTradingSymbol;
  readonly tradeCount: number;
  readonly winningTrades: number;
  readonly losingTrades: number;
  readonly breakevenTrades: number;
  readonly netRealizedPnl: string;
  readonly grossRealizedPnl: string | null;
  readonly winRate: string;
  readonly averageTradePnl: string;
  /** Closing volume only, across the selected completed positions. */
  readonly totalVolume: string;
}

export interface TraderAnalytics {
  readonly summary: TraderAnalyticsSummary;
  readonly direction: TraderAnalyticsDirectionBreakdown;
  readonly daily: readonly TraderAnalyticsDailyPoint[];
  readonly symbols: readonly TraderAnalyticsSymbolPerformance[];
}

export type TraderAccountContext =
  | Readonly<{
      kind: "CHALLENGE";
      challengeId: string | null;
      challengeType: string | null;
      challengeStatus: string | null;
      phaseNumber: number | null;
      attemptNumber: number | null;
    }>
  | Readonly<{
      kind: "FUNDED";
      fundedAccountId: string | null;
      mode: string | null;
      status: string | null;
      fundedSize: string | null;
    }>
  | Readonly<{ kind: "COMPETITION" }>;

export interface TraderTradingAccount {
  /**
   * Optional lifecycle projection of the accounts page (`GET /trading/accounts`). Absent on
   * servers that do not compose it; a client must then fetch `TRADER_TRADING_API.lifecycle`.
   */
  readonly lifecycle?: AccountLifecycleResult;
  readonly publicAccountId: string;
  readonly purpose: "CHALLENGE" | "FUNDED" | "COMPETITION";
  readonly status: string;
  readonly currency: string;
  readonly accountSize: string;
  readonly context: TraderAccountContext;
  readonly capabilities: Readonly<{
    orderTypes: readonly TraderOrderType[];
    cancelPendingOrder: true;
    closePosition: true;
    partialClose: true;
  }>;
}

export interface TraderSymbolCatalogEntry {
  /** Static presentation metadata, independent of realtime quotes and order inputs. */
  readonly digits: number;
  readonly tickSize: string;
  readonly symbol: CanonicalTradingSymbol;
  readonly assetClass: "FOREX" | "METAL" | "INDEX";
  readonly enabled: boolean;
  readonly orderTypes: readonly TraderOrderType[];
}

export interface TraderAccountRiskSnapshot {
  readonly publicAccountId: string;
  readonly purpose: "CHALLENGE" | "FUNDED" | "COMPETITION";
  readonly status: "ACTIVE" | "LOCKED" | "BREACH_PROCESSING";
  readonly currency: "USD";
  readonly accountSize: string;
  readonly balance: string;
  readonly realizedPnl: string;
  readonly riskAvailability: "AVAILABLE" | "UNAVAILABLE";
  readonly riskAsOf: string | null;
  readonly equity: string | null;
  readonly floatingPnl: string | null;
  readonly usedMargin: string | null;
  readonly freeMargin: string | null;
}

export interface TraderRealtimeTicket {
  /** Opaque single-use credential; keep in memory and send immediately in AUTH. */
  readonly ticket: string;
  readonly expiresIn: number;
}

export type TraderRealtimeClientFrame =
  | Readonly<{ v: 1; type: "AUTH"; token: string }>
  | Readonly<{ v: 1; type: "SUBSCRIBE"; symbols: readonly CanonicalTradingSymbol[] }>
  | Readonly<{ v: 1; type: "UNSUBSCRIBE"; symbols: readonly CanonicalTradingSymbol[] }>;

export interface TraderRealtimeAccountSnapshot {
  readonly publicAccountId: string;
  readonly status: "ACTIVE" | "LOCKED" | "BREACH_PROCESSING";
  readonly balance: string;
  readonly riskAvailability: "AVAILABLE" | "UNAVAILABLE";
  readonly riskAsOf: string | null;
  readonly equity: string | null;
  readonly floatingPnl: string | null;
  readonly usedMargin: string | null;
  readonly freeMargin: string | null;
}

export interface TraderRealtimeQuote {
  readonly symbol: CanonicalTradingSymbol;
  readonly bid: string;
  readonly ask: string;
  readonly providerTimestamp: string | null;
  readonly engineTimestamp: string;
  readonly sequence: string;
}

export type TraderRealtimeServerFrame =
  | Readonly<{ v: 1; type: "AUTH_OK"; accounts: readonly string[] }>
  | Readonly<{
      v: 1;
      type: "SNAPSHOT";
      accounts: readonly TraderRealtimeAccountSnapshot[];
      quotes: readonly TraderRealtimeQuote[];
    }>
  | Readonly<{ v: 1; type: "QUOTE"; quote: TraderRealtimeQuote }>
  | Readonly<{ v: 1; type: "ACCOUNT_RISK"; account: TraderRealtimeAccountSnapshot }>
  | Readonly<{
      v: 1;
      type: "ACCOUNT_STATUS";
      publicAccountId: string;
      status: TraderRealtimeAccountSnapshot["status"];
    }>
  | Readonly<{
      v: 1;
      type: "RISK_BREACH";
      publicAccountId: string;
      status: "BREACH_PROCESSING";
      riskBreachId: string;
      triggeredRuleIds: readonly string[];
      detectedAt: string;
    }>
  | Readonly<{ v: 1; type: "ERROR"; code: string; message: string }>;

export const TRADER_TRADING_API = Object.freeze({
  accounts: "/api/v1/trading/accounts",
  symbols: "/api/v1/trading/symbols",
  bars: (symbol: CanonicalTradingSymbol) =>
    `/api/v1/trading/symbols/${encodeURIComponent(symbol)}/bars`,
  realtimeTicket: "/api/v1/realtime/ticket",
  websocket: "/realtime",
  snapshot: (publicAccountId: string) =>
    `/api/v1/trading/accounts/${encodeURIComponent(publicAccountId)}/snapshot`,
  orders: (publicAccountId: string) =>
    `/api/v1/trading/accounts/${encodeURIComponent(publicAccountId)}/orders`,
  cancelOrder: (publicAccountId: string, orderId: string) =>
    `/api/v1/trading/accounts/${encodeURIComponent(publicAccountId)}/orders/${encodeURIComponent(orderId)}/cancel`,
  positions: (publicAccountId: string) =>
    `/api/v1/trading/accounts/${encodeURIComponent(publicAccountId)}/positions`,
  tradeHistory: (publicAccountId: string) =>
    `/api/v1/trading/accounts/${encodeURIComponent(publicAccountId)}/trade-history`,
  lifecycle: (publicAccountId: string) =>
    `/api/v1/trading/accounts/${encodeURIComponent(publicAccountId)}/lifecycle`,
  /** Batched lifecycle read: repeat `accountId` per account (at most 100). */
  accountLifecycles: "/api/v1/trading/account-lifecycles",
  analytics: (publicAccountId: string) =>
    `/api/v1/trading/accounts/${encodeURIComponent(publicAccountId)}/analytics`,
  modifyProtection: (publicAccountId: string, positionId: string) =>
    `/api/v1/trading/accounts/${encodeURIComponent(publicAccountId)}/positions/${encodeURIComponent(positionId)}/protection`,
  closePosition: (publicAccountId: string, positionId: string) =>
    `/api/v1/trading/accounts/${encodeURIComponent(publicAccountId)}/positions/${encodeURIComponent(positionId)}/close`,
});
