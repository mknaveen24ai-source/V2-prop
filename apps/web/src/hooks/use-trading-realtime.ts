import * as React from "react";
import type {
  CanonicalTradingSymbol,
  TraderRealtimeAccountSnapshot,
  TraderRealtimeQuote,
} from "@propfirm/contracts/trading";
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
