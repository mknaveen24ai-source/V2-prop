import * as React from "react";
import { ChartColumnIcon, RefreshCwIcon } from "lucide-react";
import { Link } from "react-router-dom";
import type {
  CanonicalTradingSymbol,
  TraderAnalytics,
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
import { Field, FieldGroup, FieldLabel } from "@propfirm/ui/components/field";
import { Input } from "@propfirm/ui/components/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@propfirm/ui/components/select";
import { Skeleton } from "@propfirm/ui/components/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@propfirm/ui/components/toggle-group";
import { TradingAccountSelector } from "../components/trading/trading-account-selector";
import { AnalyticsKpiGrid } from "../components/trading/analytics-kpi-grid";
import { AnalyticsPnlChart } from "../components/trading/analytics-pnl-chart";
import {
  AnalyticsBreakdown,
  AnalyticsDirectionBreakdown,
} from "../components/trading/analytics-breakdown";
import { AnalyticsSymbolTable } from "../components/trading/analytics-symbol-table";
import { AnalyticsActivityChart } from "../components/trading/analytics-activity-chart";
import { useDocumentMeta } from "../hooks/use-document-meta";
import { getTraderAnalytics, listTradingAccounts, listTradingSymbols } from "../lib/trading-api";
import {
  Day42AppShell,
  resourceErrorMessage,
  useSessionAwareError,
  useTraderSession,
  type RouteResource,
} from "./day42-route-utils";

interface Bootstrap {
  readonly accounts: readonly TraderTradingAccount[];
  readonly symbols: readonly TraderSymbolCatalogEntry[];
}
type Preset = "7D" | "30D" | "90D" | "All";
interface Selection {
  readonly accountId: string | null;
  readonly symbol: CanonicalTradingSymbol | "ALL";
  readonly preset: Preset | "Custom";
  readonly from: string;
  readonly to: string;
  readonly presetRange: Readonly<{ from: string; to: string }> | null;
}

function localDateToUtc(value: string): string | undefined {
  if (value === "") return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

function localInputValue(date: Date): string {
  // Keep preset bounds exact in presetRange; these local inputs are their editable presentation.
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 23);
}

function AnalyticsLoading() {
  return (
    <div
      role="status"
      aria-label="Loading analytics"
      aria-busy="true"
      className="flex min-w-0 flex-col gap-5"
    >
      <span className="sr-only">Loading analytics…</span>
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-3 2xl:grid-cols-6">
        {Array.from({ length: 6 }, (_, index) => (
          <Skeleton key={index} className="h-32 w-full" />
        ))}
      </div>
      <Skeleton className="h-96 w-full" />
    </div>
  );
}

export function AnalyticsRoute() {
  useDocumentMeta(
    "Analytics — Prop Venturas",
    "Review your closed-trade performance and daily PnL.",
  );
  const { session, retry: retrySession } = useTraderSession();
  const normalizeSessionError = useSessionAwareError();
  const [bootstrapVersion, retryBootstrap] = React.useReducer((value: number) => value + 1, 0);
  const [refreshVersion, refreshAnalytics] = React.useReducer((value: number) => value + 1, 0);
  const [bootstrap, setBootstrap] = React.useState<RouteResource<Bootstrap>>({ status: "loading" });
  const [selection, setSelection] = React.useState<Selection>({
    accountId: null,
    symbol: "ALL",
    preset: "All",
    from: "",
    to: "",
    presetRange: null,
  });
  const [analytics, setAnalytics] = React.useState<Readonly<{
    key: string;
    resource: RouteResource<TraderAnalytics>;
  }> | null>(null);
  const from = selection.presetRange?.from ?? localDateToUtc(selection.from);
  const to = selection.presetRange?.to ?? localDateToUtc(selection.to);
  const invalidRange =
    (selection.from !== "" && from === undefined) ||
    (selection.to !== "" && to === undefined) ||
    (from !== undefined && to !== undefined && from > to);
  // Rendering is bound to the new identity immediately, before effect cleanup or response arrival.
  const requestKey = JSON.stringify([
    selection.accountId,
    selection.symbol,
    from,
    to,
    refreshVersion,
  ]);
  const resource: RouteResource<TraderAnalytics> =
    analytics?.key === requestKey ? analytics.resource : { status: "loading" };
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
        setSelection((current) =>
          accounts.some((item) => item.publicAccountId === current.accountId)
            ? current
            : { ...current, accountId: accounts[0]?.publicAccountId ?? null },
        );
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
    setAnalytics({ key: requestKey, resource: { status: "loading" } });
    void getTraderAnalytics(selection.accountId, {
      ...(selection.symbol === "ALL" ? {} : { symbol: selection.symbol }),
      ...(from === undefined ? {} : { from }),
      ...(to === undefined ? {} : { to }),
      signal: controller.signal,
    })
      .then((data) => {
        if (active) setAnalytics({ key: requestKey, resource: { status: "ready", data } });
      })
      .catch((error: unknown) => {
        if (!active || controller.signal.aborted) return;
        const apiError = normalizeSessionError(error);
        if (apiError !== null)
          setAnalytics({ key: requestKey, resource: { status: "error", error: apiError } });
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
    selection.symbol,
    session.status,
    to,
  ]);

  function selectPreset(preset: Preset) {
    if (preset === "All") {
      setSelection((current) => ({ ...current, preset, from: "", to: "", presetRange: null }));
      return;
    }
    const days = preset === "7D" ? 7 : preset === "30D" ? 30 : 90;
    const now = new Date();
    const start = new Date(now.getTime() - days * 86_400_000);
    setSelection((current) => ({
      ...current,
      preset,
      from: localInputValue(start),
      to: localInputValue(now),
      presetRange: { from: start.toISOString(), to: now.toISOString() },
    }));
  }

  return (
    <Day42AppShell
      sectionLabel="Closed-trade performance"
      session={session}
      onRetrySession={retrySession}
    >
      <div className="flex min-w-0 flex-col gap-5 p-4 sm:p-6 lg:p-8">
        <header className="workspace-page-header flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-heading font-semibold tracking-tight">Analytics</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Understand your performance, one closed trade at a time.
            </p>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-3">
            {bootstrap.status === "ready" && selection.accountId !== null ? (
              <TradingAccountSelector
                accounts={bootstrap.data.accounts}
                selectedAccountId={selection.accountId}
                onSelect={(accountId) => setSelection((current) => ({ ...current, accountId }))}
              />
            ) : null}
            <Button
              type="button"
              variant="outline"
              disabled={
                session.status !== "ready" ||
                bootstrap.status === "loading" ||
                invalidRange ||
                (account !== undefined && resource.status === "loading")
              }
              onClick={() => (account === undefined ? retryBootstrap() : refreshAnalytics())}
            >
              <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
              Refresh
            </Button>
          </div>
        </header>
        {session.status !== "ready" || bootstrap.status === "loading" ? (
          <AnalyticsLoading />
        ) : bootstrap.status === "error" ? (
          <Alert variant="destructive">
            <AlertTitle>Trading accounts unavailable</AlertTitle>
            <AlertDescription>
              We could not load your trading accounts and symbol catalog.
              <Button
                type="button"
                variant="outline"
                size="sm"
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
              <EmptyTitle>No trading accounts yet</EmptyTitle>
              <EmptyDescription>
                Your analytics will be available when you have a trading account.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <>
            <FieldGroup
              aria-label="Analytics filters"
              className="grid min-w-0 gap-4 rounded-xl border border-border/70 bg-card p-5 sm:grid-cols-2 xl:grid-cols-4"
            >
              <Field>
                <FieldLabel id="analytics-range-label">Range</FieldLabel>
                <ToggleGroup
                  type="single"
                  size="sm"
                  value={selection.preset === "Custom" ? "" : selection.preset}
                  aria-labelledby="analytics-range-label"
                  className="flex-wrap gap-1"
                  onValueChange={(value) => {
                    if (value === "7D" || value === "30D" || value === "90D" || value === "All")
                      selectPreset(value);
                  }}
                >
                  {(["7D", "30D", "90D", "All"] as const).map((preset) => (
                    <ToggleGroupItem
                      key={preset}
                      type="button"
                      value={preset}
                      className="min-h-11"
                      onClick={() => {
                        if (selection.preset === preset) selectPreset(preset);
                      }}
                    >
                      {preset}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </Field>
              <Field>
                <FieldLabel htmlFor="analytics-symbol">Symbol</FieldLabel>
                <Select
                  value={selection.symbol}
                  onValueChange={(value) =>
                    setSelection((current) => ({
                      ...current,
                      symbol: value as Selection["symbol"],
                    }))
                  }
                >
                  <SelectTrigger id="analytics-symbol" className="w-full">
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
              {(["from", "to"] as const).map((field) => (
                <Field key={field} data-invalid={invalidRange} className="min-w-0">
                  <FieldLabel htmlFor={`analytics-${field}`}>
                    {field === "from" ? "From" : "To"}
                  </FieldLabel>
                  <Input
                    id={`analytics-${field}`}
                    type="datetime-local"
                    step="0.001"
                    value={selection[field]}
                    className="min-w-0"
                    aria-invalid={invalidRange}
                    aria-describedby="analytics-date-help"
                    onChange={(event) =>
                      setSelection((current) => ({
                        ...current,
                        [field]: event.target.value,
                        preset: "Custom",
                        presetRange: null,
                      }))
                    }
                  />
                </Field>
              ))}
              <p
                id="analytics-date-help"
                className="text-caption text-muted-foreground sm:col-span-2 xl:col-span-4"
              >
                Filter by close time. Dates use your local time; trading days use UTC.
              </p>
            </FieldGroup>
            {invalidRange ? (
              <Alert variant="destructive">
                <AlertTitle>Check the date range</AlertTitle>
                <AlertDescription>
                  Enter valid dates. From must be before or equal to To.
                </AlertDescription>
              </Alert>
            ) : resource.status === "loading" ? (
              <AnalyticsLoading />
            ) : resource.status === "error" ? (
              <Alert variant="destructive">
                <AlertTitle>Analytics unavailable</AlertTitle>
                <AlertDescription>
                  {resourceErrorMessage(resource.error, "analytics")}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="mt-3"
                    onClick={refreshAnalytics}
                  >
                    Retry
                  </Button>
                </AlertDescription>
              </Alert>
            ) : resource.data.summary.totalClosedTrades === 0 ? (
              <Empty className="min-h-80 bg-card">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <ChartColumnIcon aria-hidden="true" />
                  </EmptyMedia>
                  <EmptyTitle>No trading analytics yet</EmptyTitle>
                  <EmptyDescription>
                    Your performance metrics, win rate, and charts will appear here after you close
                    trades.
                  </EmptyDescription>
                </EmptyHeader>
                <Button asChild>
                  <Link to="/app/trading">Go to Trading</Link>
                </Button>
              </Empty>
            ) : (
              <div key={requestKey} className="flex min-w-0 flex-col gap-5">
                <AnalyticsKpiGrid summary={resource.data.summary} currency={account.currency} />
                <div className="grid min-w-0 items-start gap-5 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
                  <AnalyticsPnlChart
                    points={resource.data.daily}
                    netRealizedPnl={resource.data.summary.netRealizedPnl}
                    currency={account.currency}
                  />
                  <AnalyticsBreakdown summary={resource.data.summary} currency={account.currency} />
                </div>
                <div className="grid min-w-0 items-start gap-5 xl:grid-cols-2">
                  <AnalyticsActivityChart
                    points={resource.data.daily}
                    currency={account.currency}
                  />
                  <AnalyticsDirectionBreakdown
                    direction={resource.data.direction}
                    currency={account.currency}
                  />
                </div>
                <AnalyticsSymbolTable symbols={resource.data.symbols} currency={account.currency} />
              </div>
            )}
          </>
        )}
      </div>
    </Day42AppShell>
  );
}
