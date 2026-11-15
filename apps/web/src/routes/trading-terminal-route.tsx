import { useTradingEntitlement } from "../hooks/use-trading-entitlement";
import * as React from "react";
import { AlertTriangleIcon, RadioTowerIcon, RefreshCwIcon } from "lucide-react";
import { useNavigate } from "react-router-dom";
import type {
  CanonicalTradingSymbol,
  PlaceTraderOrderRequest,
  TraderAccountRiskSnapshot,
  TraderOrder,
  TraderPosition,
  TraderSymbolCatalogEntry,
  TraderTradingAccount,
} from "@propfirm/contracts/trading";
import { Alert, AlertDescription, AlertTitle } from "@propfirm/ui/components/alert";
import { Button } from "@propfirm/ui/components/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@propfirm/ui/components/empty";
import { Skeleton } from "@propfirm/ui/components/skeleton";
import { cn } from "@propfirm/ui/lib/utils";
import { AccountStrip } from "../components/trading/account-strip";
import { AccountLifecyclePanel } from "../components/account-lifecycle-panel";
import { LiveMarketWorkspace } from "../components/trading/live-market-workspace";
import { OrderTicket } from "../components/trading/order-ticket";
import { PositionsOrdersPanel } from "../components/trading/positions-orders-panel";
import { RiskAlertPanel } from "../components/trading/risk-alert-panel";
import { SymbolWatchlist } from "../components/trading/symbol-watchlist";
import { TerminalHeader } from "../components/trading/terminal-header";
import { TradingAccountSelector } from "../components/trading/trading-account-selector";
import { useTradingConnection, useTradingRealtime } from "../hooks/use-trading-realtime";
import { useDocumentMeta } from "../hooks/use-document-meta";
import {
  cancelTraderOrder,
  closeTraderPosition,
  modifyTraderProtection,
  getTradingAccountSnapshot,
  listTraderOrders,
  listTraderPositions,
  listTradingAccounts,
  listTradingSymbols,
  placeTraderOrder,
} from "../lib/trading-api";
import {
  Day42AppShell,
  useSessionAwareError,
  useTraderSession,
  type RouteResource,
} from "./day42-route-utils";

type MobileSection = "market" | "trade" | "records";

interface TerminalBootstrap {
  readonly accounts: readonly TraderTradingAccount[];
  readonly symbols: readonly TraderSymbolCatalogEntry[];
}

function TradingTerminalSkeleton() {
  return (
    <div className="p-3 sm:p-4 lg:p-5" aria-label="Loading trading terminal" aria-busy="true">
      <div className="flex flex-col gap-4">
        <Skeleton className="h-16 w-full max-w-2xl" />
        <Skeleton className="h-28 w-full" />
        <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_18rem]">
          <Skeleton className="h-[34rem] w-full" />
          <Skeleton className="h-[34rem] w-full" />
        </div>
        <Skeleton className="h-64 w-full" />
      </div>
    </div>
  );
}

function BootstrapError({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <div className="p-4 sm:p-6">
      <Alert variant="destructive" className="mx-auto max-w-3xl">
        <AlertTriangleIcon aria-hidden="true" />
        <AlertTitle>Trading terminal unavailable</AlertTitle>
        <AlertDescription>
          Trading accounts or the canonical symbol catalog could not be loaded. No market or account
          values were substituted.
          <Button type="button" variant="outline" size="sm" className="mt-3" onClick={onRetry}>
            <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
            Retry terminal load
          </Button>
        </AlertDescription>
      </Alert>
    </div>
  );
}

function TradingTerminalEmpty() {
  return (
    <div className="p-4 sm:p-6">
      <Empty className="mx-auto min-h-72 max-w-3xl bg-card">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <RadioTowerIcon aria-hidden="true" />
          </EmptyMedia>
          <EmptyTitle>
            <h2>No enabled symbols</h2>
          </EmptyTitle>
          <EmptyDescription>
            The canonical symbol catalog returned no enabled launch symbols.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    </div>
  );
}

export function TradingTerminalRoute() {
  useDocumentMeta(
    "Trading Terminal — Prop Venturas",
    "Use the authenticated Prop Venturas trading terminal with Engine-authoritative state.",
  );
  const navigate = useNavigate();
  const normalizeSessionError = useSessionAwareError();
  const { session, retry: retrySession } = useTraderSession();
  const [bootstrapVersion, retryBootstrap] = React.useReducer((value: number) => value + 1, 0);
  const revalidateSelectedRef = React.useRef<() => void>(() => undefined);
  const pollSelectedRef = React.useRef<() => void>(() => undefined);
  const socketRefreshSelectedRef = React.useRef<() => void>(() => undefined);
  const selectedRequestGenerationRef = React.useRef(0);
  const [bootstrap, setBootstrap] = React.useState<RouteResource<TerminalBootstrap>>({
    status: "loading",
  });
  const [selectedAccountId, setSelectedAccountId] = React.useState<string | null>(null);
  const [selectedSymbol, setSelectedSymbol] = React.useState<CanonicalTradingSymbol | null>(null);
  const entitlement = useTradingEntitlement(selectedAccountId, selectedSymbol);
  const [snapshot, setSnapshot] = React.useState<RouteResource<TraderAccountRiskSnapshot>>({
    status: "loading",
  });
  const [orders, setOrders] = React.useState<RouteResource<readonly TraderOrder[]>>({
    status: "loading",
  });
  const [positions, setPositions] = React.useState<RouteResource<readonly TraderPosition[]>>({
    status: "loading",
  });
  const [mobileSection, setMobileSection] = React.useState<MobileSection>("market");
  const refreshSelected = React.useCallback(() => revalidateSelectedRef.current(), []);

  React.useEffect(() => {
    if (session.status !== "ready") return;
    let active = true;
    setBootstrap({ status: "loading" });
    void Promise.all([listTradingAccounts(), listTradingSymbols()])
      .then(([accounts, catalog]) => {
        if (!active) return;
        const symbols = catalog.filter((entry) => entry.enabled);
        setBootstrap({ status: "ready", data: Object.freeze({ accounts, symbols }) });
        setSelectedAccountId((current) => {
          if (current !== null && accounts.some((account) => account.publicAccountId === current)) {
            return current;
          }
          return accounts[0]?.publicAccountId ?? null;
        });
        setSelectedSymbol((current) => {
          if (current !== null && symbols.some((entry) => entry.symbol === current)) return current;
          return symbols[0]?.symbol ?? null;
        });
      })
      .catch((error: unknown) => {
        if (!active) return;
        const apiError = normalizeSessionError(error);
        if (apiError !== null) setBootstrap({ status: "error", error: apiError });
      });
    return () => {
      active = false;
    };
  }, [bootstrapVersion, normalizeSessionError, session.status]);

  React.useEffect(() => {
    if (session.status !== "ready" || selectedAccountId === null) return;
    const accountId = selectedAccountId;
    let active = true;
    let activeRequest: Readonly<{
      controller: AbortController;
      generation: number;
      reason: "initial" | "poll" | "revalidate" | "socket";
    }> | null = null;
    let socketRefreshQueued = false;

    const refresh = async (reason: "initial" | "poll" | "revalidate" | "socket") => {
      if (!active) return;
      if (reason === "socket" && activeRequest !== null) {
        // At most one request in flight: remember that the data changed again.
        socketRefreshQueued = true;
        return;
      }
      if (reason === "poll" && activeRequest?.reason === "poll") return;
      if (reason === "poll" && activeRequest?.reason === "revalidate") return;

      activeRequest?.controller.abort();
      const controller = new AbortController();
      const generation = selectedRequestGenerationRef.current + 1;
      selectedRequestGenerationRef.current = generation;
      activeRequest = Object.freeze({ controller, generation, reason });

      if (reason === "initial" || reason === "revalidate") {
        setSnapshot({ status: "loading" });
        setOrders({ status: "loading" });
        setPositions({ status: "loading" });
      }

      const [snapshotResult, orderResult, positionResult] = await Promise.allSettled([
        getTradingAccountSnapshot(accountId, undefined, controller.signal),
        listTraderOrders(accountId, { signal: controller.signal }),
        listTraderPositions(accountId, undefined, controller.signal),
      ]);
      if (!active || generation !== selectedRequestGenerationRef.current) return;

      if (snapshotResult.status === "fulfilled") {
        setSnapshot({ status: "ready", data: snapshotResult.value });
      } else {
        const error = normalizeSessionError(snapshotResult.reason);
        if (error !== null) setSnapshot({ status: "error", error });
      }
      if (orderResult.status === "fulfilled") {
        setOrders({ status: "ready", data: orderResult.value });
      } else {
        const error = normalizeSessionError(orderResult.reason);
        if (error !== null) setOrders({ status: "error", error });
      }
      if (positionResult.status === "fulfilled") {
        setPositions({ status: "ready", data: positionResult.value });
      } else {
        const error = normalizeSessionError(positionResult.reason);
        if (error !== null) setPositions({ status: "error", error });
      }

      if (activeRequest?.generation === generation) activeRequest = null;
      if (socketRefreshQueued) {
        socketRefreshQueued = false;
        void refresh("socket");
      }
    };

    const revalidate = () => void refresh("revalidate");
    revalidateSelectedRef.current = revalidate;
    void refresh("initial");

    const poll = () => {
      if (document.visibilityState === "visible") void refresh("poll");
    };

    pollSelectedRef.current = poll;
    socketRefreshSelectedRef.current = () => void refresh("socket");
    const onVisibilityChange = poll;
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      active = false;
      selectedRequestGenerationRef.current += 1;
      if (revalidateSelectedRef.current === revalidate) {
        revalidateSelectedRef.current = () => undefined;
      }
      pollSelectedRef.current = () => undefined;
      socketRefreshSelectedRef.current = () => undefined;
      activeRequest?.controller.abort();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [normalizeSessionError, selectedAccountId, session.status]);

  const enabledSymbols = React.useMemo(
    () => (bootstrap.status === "ready" ? bootstrap.data.symbols.map((entry) => entry.symbol) : []),
    [bootstrap],
  );
  const canReceiveQuotes =
    session.status === "ready" && bootstrap.status === "ready" && enabledSymbols.length > 0;
  const onRealtimeSessionExpired = React.useCallback(() => {
    void navigate("/login", { replace: true });
  }, [navigate]);
  const onRealtimeReady = React.useCallback((reconnected: boolean) => {
    if (reconnected) refreshSelected();
  }, []);
  const realtimeStore = useTradingRealtime({
    enabled: canReceiveQuotes,
    symbols: enabledSymbols,
    onSessionExpired: onRealtimeSessionExpired,
    onReady: onRealtimeReady,
  });
  const connection = useTradingConnection(realtimeStore);

  // Socket live: the frame is the signal and the poll is the safety net. The Engine sends no
  // frame when a stop-loss or take-profit closes the only position or when a pending order
  // is cancelled or expires, so the poll runs every 10 seconds while the loaded lists show
  // an open position or a live order, and every 30 seconds when both are known to be empty.
  // Socket not live: keep the original 5-second poll. Data always comes from the API.
  const socketLive = connection.state === "live";
  const listsKnownEmpty =
    positions.status === "ready" &&
    positions.data.length === 0 &&
    orders.status === "ready" &&
    !orders.data.some(
      (order) =>
        order.status === "PENDING" || order.status === "ACCEPTED" || order.status === "TRIGGERED",
    );
  const pollMilliseconds = !socketLive ? 5_000 : listsKnownEmpty ? 30_000 : 10_000;
  React.useEffect(() => {
    if (session.status !== "ready" || selectedAccountId === null) return;
    const timer = window.setInterval(() => pollSelectedRef.current(), pollMilliseconds);
    return () => window.clearInterval(timer);
  }, [selectedAccountId, session.status, pollMilliseconds]);

  // An account frame that shows a balance, margin or status change triggers one refresh.
  // Equity and floating profit move with every quote and do not trigger a refresh.
  React.useEffect(() => {
    if (selectedAccountId === null) return;
    const accountId = selectedAccountId;
    const marker = () => {
      const account = realtimeStore.getAccount(accountId);
      return account === undefined
        ? undefined
        : [account.balance, account.usedMargin, account.status, account.riskAvailability].join("|");
    };
    let previous = marker();
    return realtimeStore.subscribeAccount(accountId, () => {
      const next = marker();
      const changed = previous !== undefined && next !== undefined && next !== previous;
      previous = next;
      if (changed) socketRefreshSelectedRef.current();
    });
  }, [realtimeStore, selectedAccountId]);

  async function handlePlace(
    publicAccountId: string,
    input: PlaceTraderOrderRequest,
    idempotencyKey: string,
  ): Promise<TraderOrder> {
    try {
      const order = await placeTraderOrder(publicAccountId, input, idempotencyKey);
      refreshSelected();
      return order;
    } catch (error: unknown) {
      throw normalizeSessionError(error) ?? error;
    }
  }

  async function handleCancel(orderId: string): Promise<void> {
    if (selectedAccountId === null) return;
    try {
      await cancelTraderOrder(selectedAccountId, orderId);
      refreshSelected();
    } catch (error: unknown) {
      throw normalizeSessionError(error) ?? error;
    }
  }

  async function handleClose(
    publicAccountId: string,
    positionId: string,
    volume: string,
    idempotencyKey: string,
  ): Promise<void> {
    try {
      await closeTraderPosition(publicAccountId, positionId, volume, idempotencyKey);
    } catch (error: unknown) {
      throw normalizeSessionError(error) ?? error;
    } finally {
      refreshSelected();
    }
  }

  async function handleProtection(
    accountId: string,
    positionId: string,
    levels: { stopLoss?: string | null; takeProfit?: string | null },
    key: string,
  ): Promise<void> {
    try {
      await modifyTraderProtection(accountId, positionId, levels, key);
    } catch (error: unknown) {
      throw normalizeSessionError(error) ?? error;
    } finally {
      refreshSelected();
    }
  }

  let content: React.ReactNode;
  if (session.status === "loading" || bootstrap.status === "loading") {
    content = <TradingTerminalSkeleton />;
  } else if (bootstrap.status === "error") {
    content = <BootstrapError onRetry={retryBootstrap} />;
  } else if (bootstrap.data.symbols.length === 0) {
    content = <TradingTerminalEmpty />;
  } else {
    const account =
      bootstrap.data.accounts.find((item) => item.publicAccountId === selectedAccountId) ??
      bootstrap.data.accounts[0];
    const symbolEntry =
      bootstrap.data.symbols.find((entry) => entry.symbol === selectedSymbol) ??
      bootstrap.data.symbols[0];
    if (symbolEntry === undefined) {
      content = <TradingTerminalSkeleton />;
    } else {
      content = (
        <div className="terminal-canvas p-3 sm:p-4 lg:p-5">
          <div className="mx-auto flex w-full max-w-[112rem] flex-col gap-3">
            <div className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4 shadow-card sm:p-5">
              <TerminalHeader state={connection.state} />
              {account === undefined ? (
                <p className="text-sm text-muted-foreground">
                  No trading accounts. Live markets are available to browse.
                </p>
              ) : (
                <TradingAccountSelector
                  accounts={bootstrap.data.accounts}
                  selectedAccountId={account.publicAccountId}
                  onSelect={setSelectedAccountId}
                />
              )}
            </div>

            {account !== undefined && (
              <>
                <RiskAlertPanel publicAccountId={account.publicAccountId} store={realtimeStore} />
                <AccountStrip
                  publicAccountId={account.publicAccountId}
                  resource={snapshot}
                  store={realtimeStore}
                />
                <AccountLifecyclePanel
                  publicAccountId={account.publicAccountId}
                  variant="compact"
                />
              </>
            )}

            <div
              className="grid grid-cols-3 gap-1 rounded-lg border border-border bg-card p-1.5 md:hidden"
              aria-label="Terminal workspace"
            >
              {(
                [
                  ["market", "Market"],
                  ["trade", "Trade"],
                  ["records", "Positions & Orders"],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={mobileSection === value}
                  onClick={() => setMobileSection(value)}
                  className={cn(
                    "min-h-11 rounded-md px-2 text-caption font-semibold outline-none transition-[color,background-color] duration-150 focus-visible:ring-2 focus-visible:ring-ring",
                    mobileSection === value
                      ? "bg-accent text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="grid min-w-0 gap-3 md:grid-cols-[minmax(0,1fr)_18rem] lg:grid-cols-[minmax(0,1fr)_17rem]">
              <div
                className={cn(
                  "min-w-0 grid-cols-[minmax(0,1fr)] gap-3 md:flex md:flex-col xl:grid xl:grid-cols-[12rem_minmax(0,1fr)]",
                  mobileSection === "market" ? "grid" : "hidden",
                )}
              >
                <SymbolWatchlist
                  symbols={bootstrap.data.symbols}
                  selectedSymbol={symbolEntry.symbol}
                  onSelect={setSelectedSymbol}
                  store={realtimeStore}
                />
                <LiveMarketWorkspace
                  entry={symbolEntry}
                  store={realtimeStore}
                  connection={connection.state}
                  onHistoryError={normalizeSessionError}
                />
              </div>
              <div className={cn("md:block", mobileSection === "trade" ? "block" : "hidden")}>
                {account === undefined ? (
                  <Alert>
                    <RadioTowerIcon aria-hidden="true" />
                    <AlertTitle>Trading account required</AlertTitle>
                    <AlertDescription>
                      <p>
                        Browse live quotes and charts. Select an eligible trading account to place
                        orders.
                      </p>
                      <Button type="button" disabled className="mt-3 w-full">
                        Place order
                      </Button>
                    </AlertDescription>
                  </Alert>
                ) : (
                  <div className="space-y-3">
                    <Alert>
                      <AlertTitle>Billing and instrument session</AlertTitle>
                      <AlertDescription>
                        {entitlement ? (
                          <>
                            <p>
                              Independent risk: {entitlement.independentRiskStatus}. New exposure:{" "}
                              {entitlement.exposureAllowed
                                ? "Eligible at the backend snapshot"
                                : "Blocked: " + entitlement.reason}
                              .
                            </p>
                            <p>
                              Session: {entitlement.session.code}. Friday cutoff:{" "}
                              {entitlement.session.mandatoryCloseAt ?? "Schedule unavailable"}.
                            </p>
                            {entitlement.unresolvedClosures.length > 0 && (
                              <p role="alert">
                                {entitlement.unresolvedClosures.length} unresolved Friday position
                                closures. Position-closing actions remain available subject to
                                executable quotes and safety checks.
                              </p>
                            )}
                          </>
                        ) : (
                          "Waiting for backend billing and session authority. New exposure is disabled."
                        )}
                      </AlertDescription>
                    </Alert>
                    <OrderTicket
                      exposureAllowed={entitlement?.exposureAllowed === true}
                      accounts={bootstrap.data.accounts}
                      selectedAccountId={account.publicAccountId}
                      onSelectAccount={setSelectedAccountId}
                      symbols={bootstrap.data.symbols}
                      selectedSymbol={symbolEntry.symbol}
                      onSelectSymbol={setSelectedSymbol}
                      connection={connection.state}
                      store={realtimeStore}
                      onPlace={handlePlace}
                    />
                  </div>
                )}
              </div>
              <div
                className={cn(
                  "min-w-0 md:col-span-2 md:block",
                  mobileSection === "records" ? "block" : "hidden",
                )}
              >
                {account !== undefined && (
                  <PositionsOrdersPanel
                    key={account.publicAccountId}
                    account={account}
                    symbols={bootstrap.data.symbols}
                    orders={orders}
                    positions={positions}
                    onRefresh={refreshSelected}
                    onCancel={handleCancel}
                    onClose={handleClose}
                    onModify={handleProtection}
                  />
                )}
              </div>
            </div>
          </div>
        </div>
      );
    }
  }

  return (
    <Day42AppShell
      sectionLabel="Authenticated trading terminal"
      session={session}
      onRetrySession={retrySession}
    >
      {content}
    </Day42AppShell>
  );
}
