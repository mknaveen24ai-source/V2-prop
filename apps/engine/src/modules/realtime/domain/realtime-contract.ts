import type { AcceptedQuote } from "../../market-data/domain/index.js";
import type { HydratedTradingAccount } from "../../runtime/domain/index.js";

export const TRADER_REALTIME_PROTOCOL_VERSION = 1 as const;

export type TraderRealtimeClientFrame =
  | Readonly<{ v: 1; type: "AUTH"; token: string }>
  | Readonly<{ v: 1; type: "SUBSCRIBE"; symbols: readonly string[] }>
  | Readonly<{ v: 1; type: "UNSUBSCRIBE"; symbols: readonly string[] }>;

export type TraderRealtimeRiskAvailability = "AVAILABLE" | "UNAVAILABLE";

export interface TraderRealtimeRiskFreshness {
  readonly riskAvailability: TraderRealtimeRiskAvailability;
  readonly riskAsOf: string | null;
}

export interface TraderRealtimeAccountSnapshot {
  readonly publicAccountId: string;
  readonly status: HydratedTradingAccount["status"];
  readonly balance: string;
  readonly riskAvailability: TraderRealtimeRiskAvailability;
  readonly riskAsOf: string | null;
  readonly equity: string | null;
  readonly floatingPnl: string | null;
  readonly usedMargin: string | null;
  readonly freeMargin: string | null;
}

export interface TraderRealtimeQuote {
  readonly symbol: string;
  readonly bid: string;
  readonly ask: string;
  readonly providerTimestamp: string | null;
  readonly engineTimestamp: string;
  readonly sequence: string;
}

export type TraderRealtimeServerFrame =
  | Readonly<{
      v: 1;
      type: "AUTH_OK";
      accounts: readonly string[];
    }>
  | Readonly<{
      v: 1;
      type: "SNAPSHOT";
      accounts: readonly TraderRealtimeAccountSnapshot[];
      quotes: readonly TraderRealtimeQuote[];
    }>
  | Readonly<{ v: 1; type: "QUOTE"; quote: TraderRealtimeQuote }>
  | Readonly<{
      v: 1;
      type: "ACCOUNT_RISK";
      account: TraderRealtimeAccountSnapshot;
    }>
  | Readonly<{
      v: 1;
      type: "ACCOUNT_STATUS";
      publicAccountId: string;
      status: HydratedTradingAccount["status"];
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
  | Readonly<{
      v: 1;
      type: "ERROR";
      code: string;
      message: string;
    }>;

export class TraderRealtimeProtocolError extends Error {
  override readonly name = "TraderRealtimeProtocolError";
}

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TraderRealtimeProtocolError("Realtime frame must be an object");
  }
  return value as Record<string, unknown>;
}

function symbols(value: unknown): readonly string[] {
  if (!Array.isArray(value) || value.length > 30) {
    throw new TraderRealtimeProtocolError("symbols must contain at most 30 non-empty strings");
  }
  const parsed: string[] = [];
  for (const symbol of value as readonly unknown[]) {
    if (typeof symbol !== "string" || symbol.length === 0) {
      throw new TraderRealtimeProtocolError("symbols must contain at most 30 non-empty strings");
    }
    parsed.push(symbol);
  }
  return Object.freeze(parsed);
}

export function parseTraderRealtimeClientFrame(raw: string): TraderRealtimeClientFrame {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (error: unknown) {
    throw new TraderRealtimeProtocolError("Realtime frame must be valid JSON", { cause: error });
  }
  const frame = object(parsed);
  if (frame["v"] !== TRADER_REALTIME_PROTOCOL_VERSION || typeof frame["type"] !== "string") {
    throw new TraderRealtimeProtocolError("Unsupported realtime frame version or type");
  }
  if (frame["type"] === "AUTH") {
    if (typeof frame["token"] !== "string" || frame["token"].length === 0) {
      throw new TraderRealtimeProtocolError("AUTH token is required");
    }
    return Object.freeze({ v: 1, type: "AUTH", token: frame["token"] });
  }
  if (frame["type"] === "SUBSCRIBE" || frame["type"] === "UNSUBSCRIBE") {
    return Object.freeze({ v: 1, type: frame["type"], symbols: symbols(frame["symbols"]) });
  }
  throw new TraderRealtimeProtocolError("Unknown realtime frame type");
}

export function realtimeAccountSnapshot(
  account: HydratedTradingAccount,
  freshness: TraderRealtimeRiskFreshness,
): TraderRealtimeAccountSnapshot {
  const available = freshness.riskAvailability === "AVAILABLE" && freshness.riskAsOf !== null;
  return Object.freeze({
    publicAccountId: account.publicAccountId,
    status: account.status,
    balance: account.balance,
    riskAvailability: available ? "AVAILABLE" : "UNAVAILABLE",
    riskAsOf: freshness.riskAsOf,
    equity: available ? account.equitySnapshot : null,
    floatingPnl: available ? account.floatingPnlSnapshot : null,
    usedMargin: available ? account.usedMarginSnapshot : null,
    freeMargin: available ? account.freeMarginSnapshot : null,
  });
}

export function realtimeQuote(quote: AcceptedQuote): TraderRealtimeQuote {
  return Object.freeze({
    symbol: quote.symbol,
    bid: quote.bid,
    ask: quote.ask,
    providerTimestamp: quote.providerTimestamp,
    engineTimestamp: quote.receivedTimestamp,
    sequence: quote.normalizedSequence.toString(),
  });
}

export function realtimeFrame<Frame extends TraderRealtimeServerFrame>(frame: Frame): string {
  return JSON.stringify(frame);
}
