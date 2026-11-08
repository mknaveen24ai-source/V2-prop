import * as React from "react";
import { ChevronDownIcon, ChevronUpIcon, HistoryIcon, RefreshCwIcon } from "lucide-react";
import type {
  CanonicalTradingSymbol,
  TraderCompletedTrade,
  TraderSymbolCatalogEntry,
  TraderTradeHistory,
} from "@propfirm/contracts/trading";
import { Alert, AlertDescription, AlertTitle } from "@propfirm/ui/components/alert";
import { Badge } from "@propfirm/ui/components/badge";
import { Button } from "@propfirm/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@propfirm/ui/components/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@propfirm/ui/components/empty";
import { Skeleton } from "@propfirm/ui/components/skeleton";
import { cn } from "@propfirm/ui/lib/utils";
import { formatDateTime } from "../../lib/date-display";
import {
  formatCurrencyForDisplay,
  formatPriceForDisplay,
  formatVolumeForDisplay,
} from "../../lib/decimal-display";
import { resourceErrorMessage, type RouteResource } from "../../routes/day42-route-utils";

type Catalog = ReadonlyMap<CanonicalTradingSymbol, TraderSymbolCatalogEntry>;
const cell = "whitespace-nowrap px-3 py-3";
const heading = "whitespace-nowrap px-3 py-2.5 font-semibold";
const closeReasonLabels = {
  MANUAL: "Manual",
  STOP_LOSS: "Stop loss",
  TAKE_PROFIT: "Take profit",
  BREACH_LIQUIDATION: "Liquidation",
  NEWS_WINDOW: "News restriction",
  FRIDAY_SESSION_CLOSE: "Friday mandatory close",
  COMPETITION_END: "Competition end",
  SUBSCRIPTION_EXPIRY: "Subscription expiry",
  EVALUATION_QUALIFICATION: "Evaluation qualification",
  ACCOUNT_TERMINATION: "Account termination",
} as const;

function price(value: string | null, symbol: CanonicalTradingSymbol, catalog: Catalog): string {
  const specification = catalog.get(symbol);
  return value === null || specification === undefined
    ? "—"
    : formatPriceForDisplay(value, specification.digits);
}

function money(value: string | null, currency: string): string {
  return value === null ? "—" : formatCurrencyForDisplay(value, currency);
}

function Pnl({ value, currency }: { readonly value: string | null; readonly currency: string }) {
  // Exact string sign/zero checks only; no financial arithmetic or float conversion.
  const color =
    value === null || !/[1-9]/.test(value)
      ? "text-foreground"
      : value.startsWith("-")
        ? "text-danger"
        : "text-success [[data-theme=light]_&]:text-primary-hover";
  return <span className={cn("numeric font-semibold", color)}>{money(value, currency)}</span>;
}

function TradeRow({
  trade,
  catalog,
  currency,
}: {
  readonly trade: TraderCompletedTrade;
  readonly catalog: Catalog;
  readonly currency: string;
}) {
  const [expanded, setExpanded] = React.useState(false);
  const detailId = React.useId();
  return (
    <>
      <tr className="hover:bg-background-secondary/50">
        <td className={cn(cell, "sticky left-0 z-10 bg-card font-semibold")}>{trade.symbol}</td>
        <td className={cell}>
          <Badge variant="outline">{trade.side}</Badge>
        </td>
        <td className={cn(cell, "numeric")}>{formatVolumeForDisplay(trade.initialVolume)}</td>
        <td className={cn(cell, "numeric")}>{price(trade.entryPrice, trade.symbol, catalog)}</td>
        <td className={cn(cell, "numeric")}>
          {price(trade.averageExitPrice, trade.symbol, catalog)}
        </td>
        <td className={cell}>
          <Pnl value={trade.netRealizedPnl} currency={currency} />
        </td>
        <td className={cn(cell, "numeric hidden @min-[90rem]:table-cell")}>
          {money(trade.grossRealizedPnl, currency)}
        </td>
        <td className={cn(cell, "numeric hidden @min-[90rem]:table-cell")}>
          <span className="block">{money(trade.commission, currency)}</span>
          <span className="block text-muted-foreground">{money(trade.swap, currency)}</span>
        </td>
        <td className={cell}>{formatDateTime(trade.openedAt)}</td>
        <td className={cell}>{formatDateTime(trade.closedAt)}</td>
        <td className={cell}>
          {trade.closeReason === null ? "—" : closeReasonLabels[trade.closeReason]}
        </td>
        <td className={cn(cell, "sticky right-0 z-10 border-l border-border bg-card")}>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-expanded={expanded}
            aria-controls={detailId}
            aria-label={`${expanded ? "Hide" : "Show"} executions for ${trade.symbol} ${trade.side} trade closed ${formatDateTime(trade.closedAt)}`}
            onClick={(event) => {
              if (!expanded)
                event.currentTarget
                  .closest<HTMLElement>('[role="region"]')
                  ?.scrollTo?.({ left: 0 });
              setExpanded((current) => !current);
            }}
          >
            {expanded ? (
              <ChevronUpIcon data-icon="inline-start" aria-hidden="true" />
            ) : (
              <ChevronDownIcon data-icon="inline-start" aria-hidden="true" />
            )}
            Details ({trade.executionCount})
          </Button>
        </td>
      </tr>
      {expanded ? (
        <tr>
          <td colSpan={12} className="bg-background-secondary px-3 py-4 sm:px-4">
            <div id={detailId}>
              <h3 className="mb-3 text-sm font-semibold">
                Executions · {trade.symbol} {trade.side}
              </h3>
              <dl className="mb-4 flex flex-wrap gap-x-8 gap-y-3 text-caption">
                {[
                  [
                    "Closed volume",
                    trade.closedVolume === null ? "—" : formatVolumeForDisplay(trade.closedVolume),
                  ],
                  ["Gross PnL", money(trade.grossRealizedPnl, currency)],
                  ["Total commission", money(trade.commission, currency)],
                  ["Total swap", money(trade.swap, currency)],
                ].map(([label, value]) => (
                  <div key={label}>
                    <dt className="text-muted-foreground">{label}</dt>
                    <dd className="numeric mt-1 font-medium">{value}</dd>
                  </div>
                ))}
              </dl>
              <table
                className="w-full min-w-[64rem] border-collapse text-left text-caption"
                aria-label={`Executions for ${trade.symbol} trade`}
              >
                <thead className="text-muted-foreground">
                  <tr>
                    {[
                      "Type",
                      "Side",
                      "Volume",
                      "Price",
                      "Commission",
                      "Swap",
                      "Gross PnL",
                      "Net PnL",
                      "Time",
                    ].map((label) => (
                      <th key={label} scope="col" className={heading}>
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {trade.executions.map((execution) => (
                    <tr key={execution.id}>
                      <td className={cn(cell, "font-medium")}>{execution.executionType}</td>
                      <td className={cell}>{execution.side}</td>
                      <td className={cn(cell, "numeric")}>
                        {formatVolumeForDisplay(execution.volume)}
                      </td>
                      <td className={cn(cell, "numeric")}>
                        {price(execution.executionPrice, trade.symbol, catalog)}
                      </td>
                      <td className={cn(cell, "numeric")}>
                        {money(execution.commission, currency)}
                      </td>
                      <td className={cn(cell, "numeric")}>{money(execution.swap, currency)}</td>
                      <td className={cn(cell, "numeric")}>
                        {execution.executionType === "OPEN"
                          ? "—"
                          : money(execution.grossRealizedPnl, currency)}
                      </td>
                      <td className={cell}>
                        {execution.executionType === "OPEN" ? (
                          "—"
                        ) : (
                          <Pnl value={execution.netRealizedPnl} currency={currency} />
                        )}
                      </td>
                      <td className={cell}>{formatDateTime(execution.executedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </td>
        </tr>
      ) : null}
    </>
  );
}

export function TradeHistoryPanel({
  resource,
  symbols,
  currency,
  onRetry,
  onPrevious,
  onNext,
}: {
  readonly resource: RouteResource<TraderTradeHistory>;
  readonly symbols: readonly TraderSymbolCatalogEntry[];
  readonly currency: string;
  readonly onRetry: () => void;
  readonly onPrevious: () => void;
  readonly onNext: () => void;
}) {
  const catalog = React.useMemo(
    () => new Map(symbols.map((entry) => [entry.symbol, entry])),
    [symbols],
  );
  if (resource.status === "loading") {
    return (
      <Card>
        <CardContent
          className="flex flex-col gap-3"
          aria-label="Loading trade history"
          aria-busy="true"
        >
          {Array.from({ length: 5 }, (_, index) => (
            <Skeleton key={index} className="h-12 w-full" />
          ))}
        </CardContent>
      </Card>
    );
  }
  if (resource.status === "error") {
    return (
      <Alert variant="destructive">
        <AlertTitle>Trade history unavailable</AlertTitle>
        <AlertDescription>
          {resourceErrorMessage(resource.error, "trade history")}
          <Button type="button" variant="outline" size="sm" className="mt-3" onClick={onRetry}>
            <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
            Retry history
          </Button>
        </AlertDescription>
      </Alert>
    );
  }
  const { trades, pagination } = resource.data;
  return (
    <Card className="@container gap-0 overflow-hidden py-0" aria-label="Completed trades">
      <CardHeader className="border-b border-border px-4 py-4">
        <CardTitle asChild>
          <h2>Completed trades</h2>
        </CardTitle>
        <CardDescription>Expand a trade to inspect each execution.</CardDescription>
      </CardHeader>
      <CardContent className="px-0">
        {trades.length === 0 ? (
          <Empty className="m-4 min-h-56">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <HistoryIcon aria-hidden="true" />
              </EmptyMedia>
              <EmptyTitle>No completed trades yet.</EmptyTitle>
              <EmptyDescription>
                Your closed trades will appear here. Try adjusting your filters if you expected a
                trade.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <div
            className="max-w-full overflow-x-auto outline-none focus-visible:ring-2 focus-visible:ring-ring"
            role="region"
            aria-label="Completed trade table"
            tabIndex={0}
          >
            <table
              className="w-full min-w-[72rem] border-collapse text-left text-caption @min-[90rem]:min-w-[94rem]"
              aria-label="Trade history"
            >
              <thead className="bg-background-secondary text-muted-foreground">
                <tr>
                  {[
                    "Symbol",
                    "Side",
                    "Volume",
                    "Entry Price",
                    "Exit Price",
                    "Net PnL",
                    "Gross PnL",
                    "Commission / Swap",
                    "Opened",
                    "Closed",
                    "Reason",
                    "Details",
                  ].map((label) => (
                    <th
                      key={label}
                      scope="col"
                      className={cn(
                        heading,
                        label === "Symbol" && "sticky left-0 z-10 bg-background-secondary",
                        label === "Details" &&
                          "sticky right-0 z-10 border-l border-border bg-background-secondary",
                        (label === "Gross PnL" || label === "Commission / Swap") &&
                          "hidden @min-[90rem]:table-cell",
                      )}
                    >
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {trades.map((trade) => (
                  <TradeRow
                    key={trade.tradeId}
                    trade={trade}
                    catalog={catalog}
                    currency={currency}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
      <CardFooter
        className="flex-wrap justify-between gap-3 border-t border-border px-4 py-3"
        aria-label="Trade history pagination"
      >
        <p className="text-caption text-muted-foreground" role="status">
          {trades.length === 0
            ? "No trades on this page"
            : `Trades ${pagination.offset + 1}–${pagination.offset + trades.length}`}
        </p>
        <div className="flex gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={pagination.offset === 0}
            onClick={onPrevious}
          >
            Previous
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!pagination.hasMore || pagination.offset + pagination.limit > 100_000}
            onClick={onNext}
          >
            Next
          </Button>
        </div>
      </CardFooter>
    </Card>
  );
}
