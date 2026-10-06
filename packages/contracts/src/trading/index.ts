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
  closePosition: (publicAccountId: string, positionId: string) =>
    `/api/v1/trading/accounts/${encodeURIComponent(publicAccountId)}/positions/${encodeURIComponent(positionId)}/close`,
});
