import * as React from "react";
import type {
  CanonicalTradingSymbol,
  TraderRealtimeAccountSnapshot,
  TraderRealtimeQuote,
  TraderSymbolCatalogEntry,
} from "@propfirm/contracts/trading";
import { loadPublicRealtimeConfig } from "@propfirm/config/public";
import {
  TradingRealtimeClient,
  TradingRealtimeStore,
  getPublicRealtimeUrl,
  type TraderRiskBreachFrame,
  type TradingConnectionSnapshot,
} from "../lib/trading-realtime";

interface UseTradingRealtimeOptions {
  readonly enabled: boolean;
  readonly symbols: readonly CanonicalTradingSymbol[];
  readonly onSessionExpired: () => void;
  readonly onReady: (reconnected: boolean) => void;
}

export function useTradingRealtime({
  enabled,
  symbols,
  onSessionExpired,
  onReady,
}: UseTradingRealtimeOptions): TradingRealtimeStore {
  const [store] = React.useState(() => new TradingRealtimeStore());
  const client = React.useRef<TradingRealtimeClient | null>(null);
  const sessionExpiredCallback = React.useRef(onSessionExpired);
  const readyCallback = React.useRef(onReady);

  React.useEffect(() => {
    sessionExpiredCallback.current = onSessionExpired;
  }, [onSessionExpired]);

  React.useEffect(() => {
    readyCallback.current = onReady;
  }, [onReady]);

  React.useEffect(() => {
    if (!enabled) {
      store.setConnection("offline");
      return;
    }

    let realtimeClient: TradingRealtimeClient;
    try {
      realtimeClient = new TradingRealtimeClient({
        url: getPublicRealtimeUrl(),
        store,
        onSessionExpired: () => sessionExpiredCallback.current(),
        onReady: (reconnected) => readyCallback.current(reconnected),
      });
    } catch {
      store.setConnection("offline", {
        code: "REALTIME_CONFIG_INVALID",
        message: "Realtime is not configured for this environment.",
      });
      return;
    }

    client.current = realtimeClient;
    realtimeClient.start(symbols);
    return () => {
      client.current = null;
      realtimeClient.stop();
    };
  }, [enabled, store]);

  React.useEffect(() => {
    client.current?.setSymbols(symbols);
  }, [symbols]);

  return store;
}

export function useTradingConnection(store: TradingRealtimeStore): TradingConnectionSnapshot {
  return React.useSyncExternalStore(
    store.subscribeConnection,
    store.getConnectionSnapshot,
    store.getConnectionSnapshot,
  );
}

export function useTradingQuote(
  store: TradingRealtimeStore,
  symbol: CanonicalTradingSymbol,
): TraderRealtimeQuote | undefined {
  const subscribe = React.useCallback(
    (listener: () => void) => store.subscribeQuote(symbol, listener),
    [store, symbol],
  );
  const getSnapshot = React.useCallback(() => store.getQuote(symbol), [store, symbol]);
  return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Display-only freshness. Engine quote validation remains authoritative. */
export function useTradingQuoteFreshness(
  store: TradingRealtimeStore,
  entry: TraderSymbolCatalogEntry,
): boolean {
  const quote = useTradingQuote(store, entry.symbol);
  const connection = useTradingConnection(store);
  const [now, setNow] = React.useState(Date.now);
  const maximumAge = React.useMemo(
    () =>
      loadPublicRealtimeConfig({
        NEXT_PUBLIC_MARKET_DATA_STALE_FOREX_MS: import.meta.env
          .NEXT_PUBLIC_MARKET_DATA_STALE_FOREX_MS,
        NEXT_PUBLIC_MARKET_DATA_STALE_METAL_MS: import.meta.env
          .NEXT_PUBLIC_MARKET_DATA_STALE_METAL_MS,
        NEXT_PUBLIC_MARKET_DATA_STALE_INDEX_MS: import.meta.env
          .NEXT_PUBLIC_MARKET_DATA_STALE_INDEX_MS,
      }).staleMilliseconds[entry.assetClass],
    [entry.assetClass],
  );
  const timestamp =
    quote === undefined
      ? NaN
      : Math.min(
          Date.parse(quote.engineTimestamp),
          quote.providerTimestamp === null ? Infinity : Date.parse(quote.providerTimestamp),
        );
  React.useEffect(() => {
    const current = Date.now();
    setNow(current);
    if (!Number.isFinite(timestamp)) return;
    const remaining = timestamp + maximumAge - current;
    if (remaining <= 0) return;
    const timer = window.setTimeout(() => setNow(Date.now()), remaining);
    return () => window.clearTimeout(timer);
  }, [maximumAge, timestamp]);
  const age = Math.max(now, Date.now()) - timestamp;
  return connection.state === "live" && Number.isFinite(age) && age >= 0 && age < maximumAge;
}

export function useTradingAccount(
  store: TradingRealtimeStore,
  publicAccountId: string,
): TraderRealtimeAccountSnapshot | undefined {
  const subscribe = React.useCallback(
    (listener: () => void) => store.subscribeAccount(publicAccountId, listener),
    [publicAccountId, store],
  );
  const getSnapshot = React.useCallback(
    () => store.getAccount(publicAccountId),
    [publicAccountId, store],
  );
  return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useTradingAccountStatus(
  store: TradingRealtimeStore,
  publicAccountId: string,
): TraderRealtimeAccountSnapshot["status"] | undefined {
  const subscribe = React.useCallback(
    (listener: () => void) => store.subscribeAccount(publicAccountId, listener),
    [publicAccountId, store],
  );
  const getSnapshot = React.useCallback(
    () => store.getAccountStatus(publicAccountId),
    [publicAccountId, store],
  );
  return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useTradingRiskBreach(
  store: TradingRealtimeStore,
  publicAccountId: string,
): TraderRiskBreachFrame | undefined {
  const subscribe = React.useCallback(
    (listener: () => void) => store.subscribeRiskBreach(publicAccountId, listener),
    [publicAccountId, store],
  );
  const getSnapshot = React.useCallback(
    () => store.getRiskBreach(publicAccountId),
    [publicAccountId, store],
  );
  return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
