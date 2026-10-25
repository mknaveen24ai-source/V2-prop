import * as React from "react";
import { HistoryIcon, RefreshCwIcon } from "lucide-react";
import type {
  CanonicalTradingSymbol,
  TraderOrderSide,
  TraderSymbolCatalogEntry,
  TraderTradeHistory,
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
import { Input } from "@propfirm/ui/components/input";
import { Field, FieldGroup, FieldLabel } from "@propfirm/ui/components/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectGroup,
  SelectTrigger,
  SelectValue,
} from "@propfirm/ui/components/select";
import { Skeleton } from "@propfirm/ui/components/skeleton";
import { TradingAccountSelector } from "../components/trading/trading-account-selector";
import { TradeHistoryPanel } from "../components/trading/trade-history-panel";
import { useDocumentMeta } from "../hooks/use-document-meta";
import {
  listTraderTradeHistory,
  listTradingAccounts,
  listTradingSymbols,
} from "../lib/trading-api";
import {
  Day42AppShell,
  useSessionAwareError,
  useTraderSession,
  type RouteResource,
} from "./day42-route-utils";

interface Bootstrap {
  readonly accounts: readonly TraderTradingAccount[];
  readonly symbols: readonly TraderSymbolCatalogEntry[];
}
interface Selection {
  readonly accountId: string | null;
  readonly symbol: CanonicalTradingSymbol | "ALL";
  readonly side: TraderOrderSide | "ALL";
  readonly from: string;
  readonly to: string;
  readonly offset: number;
}
const LIMIT = 25;

function localDateToUtc(value: string): string | undefined {
  if (value === "") return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

export function TradeHistoryRoute() {
  useDocumentMeta(
    "Trade History — Prop Venturas",
    "Inspect completed trades and their execution details.",
  );
  const { session, retry: retrySession } = useTraderSession();
  const normalizeSessionError = useSessionAwareError();
  const [bootstrapVersion, retryBootstrap] = React.useReducer((value: number) => value + 1, 0);
  const [historyVersion, refreshHistory] = React.useReducer((value: number) => value + 1, 0);
  const [bootstrap, setBootstrap] = React.useState<RouteResource<Bootstrap>>({ status: "loading" });
  const [selection, setSelection] = React.useState<Selection>({
    accountId: null,
    symbol: "ALL",
    side: "ALL",
    from: "",
    to: "",
    offset: 0,
  });
  const [history, setHistory] = React.useState<Readonly<{
    key: string;
    resource: RouteResource<TraderTradeHistory>;
  }> | null>(null);
  const from = localDateToUtc(selection.from);
  const to = localDateToUtc(selection.to);
  const invalidRange =
    (selection.from !== "" && from === undefined) ||
    (selection.to !== "" && to === undefined) ||
    (from !== undefined && to !== undefined && from > to);
  // Bind rendered data to the complete request identity, even before the effect cleans up.
  const requestKey = JSON.stringify([
    selection.accountId,
    selection.symbol,
    selection.side,
    from,
    to,
    selection.offset,
    historyVersion,
  ]);
  const resource: RouteResource<TraderTradeHistory> =
    history?.key === requestKey ? history.resource : { status: "loading" };
  const account =
    bootstrap.status === "ready"
      ? bootstrap.data.accounts.find((item) => item.publicAccountId === selection.accountId)
      : undefined;

  React.useEffect(() => {
    if (session.status !== "ready") return;
    let active = true;
    setBootstrap({ status: "loading" });
    void Promise.all([listTradingAccounts(), listTradingSymbols()])
      .then(([accounts, symbols]) => {
        if (!active) return;
        setBootstrap({ status: "ready", data: { accounts, symbols } });
        setSelection((current) => {
          if (accounts.some((item) => item.publicAccountId === current.accountId)) return current;
          return { ...current, accountId: accounts[0]?.publicAccountId ?? null, offset: 0 };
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
    if (session.status !== "ready" || selection.accountId === null || invalidRange) return;
    let active = true;
    const controller = new AbortController();
    setHistory({ key: requestKey, resource: { status: "loading" } });
    void listTraderTradeHistory(selection.accountId, {
      limit: LIMIT,
      offset: selection.offset,
      ...(selection.symbol === "ALL" ? {} : { symbol: selection.symbol }),
      ...(selection.side === "ALL" ? {} : { side: selection.side }),
      ...(from === undefined ? {} : { from }),
      ...(to === undefined ? {} : { to }),
      signal: controller.signal,
    })
      .then((data) => {
        if (active) setHistory({ key: requestKey, resource: { status: "ready", data } });
      })
      .catch((error: unknown) => {
        if (!active || controller.signal.aborted) return;
        const apiError = normalizeSessionError(error);
        if (apiError !== null)
          setHistory({ key: requestKey, resource: { status: "error", error: apiError } });
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [
    from,
    invalidRange,
    normalizeSessionError,
    requestKey,
    selection.accountId,
    selection.offset,
    selection.side,
    selection.symbol,
    session.status,
    to,
  ]);

  function updateFilters(values: Partial<Selection>) {
    setSelection((current) => ({ ...current, ...values, offset: 0 }));
  }

  return (
    <Day42AppShell
      sectionLabel="Completed trading history"
      session={session}
      onRetrySession={retrySession}
    >
      <div className="flex min-w-0 flex-col gap-5 p-4 sm:p-6 lg:p-8">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-heading font-semibold tracking-tight">Trade History</h1>
            <p className="mt-1 text-sm text-muted-foreground">Completed trades, with every fill.</p>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-3">
            {bootstrap.status === "ready" && selection.accountId !== null ? (
              <TradingAccountSelector
                accounts={bootstrap.data.accounts}
                selectedAccountId={selection.accountId}
                onSelect={(accountId) => updateFilters({ accountId })}
              />
            ) : null}
            <Button
              type="button"
              variant="outline"
              disabled={
                session.status !== "ready" ||
                bootstrap.status === "loading" ||
                (account !== undefined && !invalidRange && resource.status === "loading")
              }
              onClick={() => (account === undefined ? retryBootstrap() : refreshHistory())}
            >
              <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
              Refresh
            </Button>
          </div>
        </header>
        {session.status !== "ready" || bootstrap.status === "loading" ? (
          <div aria-label="Loading trade history" aria-busy="true" className="flex flex-col gap-3">
            <Skeleton className="h-20 w-full" />
            <Skeleton className="h-72 w-full" />
          </div>
        ) : bootstrap.status === "error" ? (
          <Alert variant="destructive">
            <AlertTitle>Trading accounts unavailable</AlertTitle>
            <AlertDescription>
              We could not load your trading accounts and symbol catalog.
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="mt-3"
                onClick={retryBootstrap}
              >
                Retry accounts
              </Button>
            </AlertDescription>
          </Alert>
        ) : account === undefined ? (
          <Empty className="min-h-72 bg-card">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <HistoryIcon aria-hidden="true" />
              </EmptyMedia>
              <EmptyTitle>No trading accounts yet</EmptyTitle>
              <EmptyDescription>
                Your trade history will be available when you have a trading account.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <>
            <FieldGroup
              className="grid gap-3 rounded-lg border border-border bg-card p-4 sm:grid-cols-2 xl:grid-cols-4"
              aria-label="Trade history filters"
            >
              <Field>
                <FieldLabel htmlFor="history-symbol">Symbol</FieldLabel>
                <Select
                  value={selection.symbol}
                  onValueChange={(value) => updateFilters({ symbol: value as Selection["symbol"] })}
                >
                  <SelectTrigger id="history-symbol" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="ALL">All symbols</SelectItem>
                      {bootstrap.data.symbols.map((item) => (
                        <SelectItem key={item.symbol} value={item.symbol}>
                          {item.symbol}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
              <Field>
                <FieldLabel htmlFor="history-side">Side</FieldLabel>
                <Select
                  value={selection.side}
                  onValueChange={(value) => updateFilters({ side: value as Selection["side"] })}
                >
                  <SelectTrigger id="history-side" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="ALL">All sides</SelectItem>
                      <SelectItem value="BUY">BUY</SelectItem>
                      <SelectItem value="SELL">SELL</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
              <Field data-invalid={invalidRange}>
                <FieldLabel htmlFor="history-from">From</FieldLabel>
                <Input
                  id="history-from"
                  type="datetime-local"
                  value={selection.from}
                  onChange={(event) => updateFilters({ from: event.target.value })}
                  aria-invalid={invalidRange}
                  aria-describedby="history-date-help"
                />
              </Field>
              <Field data-invalid={invalidRange}>
                <FieldLabel htmlFor="history-to">To</FieldLabel>
                <Input
                  id="history-to"
                  type="datetime-local"
                  value={selection.to}
                  onChange={(event) => updateFilters({ to: event.target.value })}
                  aria-invalid={invalidRange}
                  aria-describedby="history-date-help"
                />
              </Field>
              <p
                id="history-date-help"
                className="text-caption text-muted-foreground sm:col-span-2 xl:col-span-4"
              >
                Filter by close time. Dates use your local time.
              </p>
            </FieldGroup>
            {invalidRange ? (
              <Alert variant="destructive">
                <AlertTitle>Check the date range</AlertTitle>
                <AlertDescription>From must be before or equal to To.</AlertDescription>
              </Alert>
            ) : (
              <TradeHistoryPanel
                key={requestKey}
                resource={resource}
                symbols={bootstrap.data.symbols}
                currency={account.currency}
                onRetry={refreshHistory}
                onPrevious={() =>
                  setSelection((current) => ({
                    ...current,
                    offset: Math.max(0, current.offset - LIMIT),
                  }))
                }
                onNext={() =>
                  setSelection((current) => ({
                    ...current,
                    offset: Math.min(100_000, current.offset + LIMIT),
                  }))
                }
              />
            )}
          </>
        )}
      </div>
    </Day42AppShell>
  );
}
