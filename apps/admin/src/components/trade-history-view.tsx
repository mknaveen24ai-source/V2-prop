import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import { isIsoInstant } from "@propfirm/contracts/common";
import { TRADER_TRADE_CLOSE_REASONS } from "@propfirm/contracts/trading";
import { Button } from "@propfirm/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@propfirm/ui/components/card";
import { Input } from "@propfirm/ui/components/input";
import { Skeleton } from "@propfirm/ui/components/skeleton";
import { useDetailedResource } from "../hooks/use-detailed-resource";
import {
  TRADE_FILTER_KEYS,
  listTradeHistory,
  type TradeFilterKey,
  type TradeFilters,
  type TradeScope,
} from "../lib/phase-history-api";
import { FailureNotice, TradeTable } from "./phase-history-ui";
import { DateValue } from "./ui";

const PAGE_SIZE = 50;
const NO_FILTERS: TradeFilters = {};
const NO_HIDDEN: readonly TradeFilterKey[] = [];
const select = (
  label: string,
  key: TradeFilterKey,
  options: readonly string[],
  draft: TradeFilters,
  set: (key: TradeFilterKey, value: string) => void,
) => (
  <label className="space-y-2 text-sm font-medium" key={key}>
    {label}
    <select
      className="admin-select"
      value={draft[key] ?? ""}
      onChange={(e) => set(key, e.target.value)}
    >
      <option value="">All</option>
      {options.map((option) => (
        <option key={option} value={option}>
          {option.replaceAll("_", " ")}
        </option>
      ))}
    </select>
  </label>
);

/**
 * Cursor-paged trade history of one scope. Filters and the cursor live in the URL, so a link, a
 * reload and the browser Back button restore the exact view, and focus returns to the results
 * heading after every page load. A fetch that is superseded is aborted and its result ignored.
 * `fixedFilters` pin an exact lineage (for example the workspace account) and are not user-editable.
 */
export function TradeHistoryView({
  scope,
  traderId,
  fixedFilters = NO_FILTERS,
  hiddenFilters = NO_HIDDEN,
}: {
  scope: TradeScope;
  traderId?: string;
  fixedFilters?: TradeFilters;
  hiddenFilters?: readonly TradeFilterKey[];
}) {
  const [params, setParams] = useSearchParams();
  const urlFilters = useMemo(() => {
    const out: TradeFilters = {};
    for (const key of TRADE_FILTER_KEYS) {
      const value = params.get(key);
      if (value) out[key] = value;
    }
    return out;
  }, [params]);
  const cursor = params.get("cursor");
  const [draft, setDraft] = useState<TradeFilters>(urlFilters);
  const [formError, setFormError] = useState<string | null>(null);
  useEffect(() => setDraft(urlFilters), [urlFilters]);
  const filters = useMemo(() => ({ ...urlFilters, ...fixedFilters }), [urlFilters, fixedFilters]);
  const resource = useDetailedResource(
    useCallback(
      (signal: AbortSignal) => listTradeHistory(scope, filters, cursor, PAGE_SIZE, signal),
      [scope, filters, cursor],
    ),
  );
  const heading = useRef<HTMLHeadingElement | null>(null);
  const mounted = useRef(false);
  useEffect(() => {
    if (resource.loading) return;
    if (mounted.current) heading.current?.focus();
    mounted.current = true;
  }, [resource.loading, cursor, filters]);

  const set = (key: TradeFilterKey, value: string) =>
    setDraft((current) => ({ ...current, [key]: value }));
  function update(next: URLSearchParams) {
    setParams(next);
  }
  function apply(event: FormEvent) {
    event.preventDefault();
    for (const key of ["from", "to"] as const) {
      const value = draft[key]?.trim();
      if (value && !isIsoInstant(value)) {
        setFormError(`${key === "from" ? "From" : "To"} must be an ISO 8601 UTC instant.`);
        return;
      }
    }
    setFormError(null);
    const next = new URLSearchParams(params);
    next.delete("cursor");
    for (const key of TRADE_FILTER_KEYS) {
      const value = draft[key]?.trim();
      if (value && !hiddenFilters.includes(key)) next.set(key, value);
      else next.delete(key);
    }
    update(next);
  }
  function clear() {
    const next = new URLSearchParams(params);
    next.delete("cursor");
    for (const key of TRADE_FILTER_KEYS) next.delete(key);
    update(next);
  }
  const visible = (key: TradeFilterKey) => !hiddenFilters.includes(key);
  const page = resource.data;
  return (
    <div className="space-y-4">
      <form
        className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4"
        onSubmit={apply}
        aria-label="Trade filters"
      >
        {visible("plan") && select("Plan", "plan", ["ONE_STEP", "TWO_STEP"], draft, set)}
        {visible("phaseNumber") && select("Phase", "phaseNumber", ["1", "2"], draft, set)}
        <label className="space-y-2 text-sm font-medium">
          Symbol
          <Input
            value={draft.symbol ?? ""}
            maxLength={12}
            onChange={(e) => set("symbol", e.target.value.toUpperCase())}
          />
        </label>
        {select("Side", "side", ["BUY", "SELL"], draft, set)}
        {select("Position status", "positionStatus", ["OPEN", "CLOSING", "CLOSED"], draft, set)}
        {select(
          "Execution type",
          "executionType",
          ["OPEN", "CLOSE", "PARTIAL_CLOSE", "SL", "TP", "LIQUIDATION"],
          draft,
          set,
        )}
        {select(
          "Order status",
          "orderStatus",
          ["PENDING", "ACCEPTED", "TRIGGERED", "FILLED", "CANCELLED", "REJECTED", "EXPIRED"],
          draft,
          set,
        )}
        {select("Close reason", "closeReason", TRADER_TRADE_CLOSE_REASONS, draft, set)}
        <label className="space-y-2 text-sm font-medium">
          Closed from (UTC)
          <Input
            value={draft.from ?? ""}
            placeholder="2026-11-01T00:00:00Z"
            onChange={(e) => set("from", e.target.value)}
          />
        </label>
        <label className="space-y-2 text-sm font-medium">
          Closed to (UTC)
          <Input
            value={draft.to ?? ""}
            placeholder="2026-11-08T00:00:00Z"
            onChange={(e) => set("to", e.target.value)}
          />
        </label>
        <div className="flex items-end gap-2">
          <Button type="submit">Apply filters</Button>
          <Button type="button" variant="outline" onClick={clear}>
            Clear
          </Button>
        </div>
      </form>
      {formError && (
        <p role="alert" className="text-sm text-danger">
          {formError}
        </p>
      )}
      <Card>
        <CardHeader>
          <CardTitle>
            <h2
              ref={heading}
              tabIndex={-1}
              className="outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Trades
            </h2>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {resource.loading ? (
            <div role="status" aria-label="Loading data" className="space-y-3">
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-24 w-full" />
            </div>
          ) : resource.error !== null || page === null ? (
            <FailureNotice error={resource.error} onRetry={resource.reload} />
          ) : (
            <>
              <p className="text-xs text-muted-foreground">
                As of <DateValue value={page.asOf} /> · account model {page.adoption.model}
                {page.adoption.ruleSnapshotVersion
                  ? ` · rule ${page.adoption.ruleSnapshotVersion}`
                  : ""}{" "}
                · newest closed first
              </p>
              {page.trades.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No trades match this scope and these filters.
                </p>
              ) : (
                <TradeTable trades={page.trades} {...(traderId ? { traderId } : {})} />
              )}
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  variant="outline"
                  disabled={cursor === null}
                  onClick={() => {
                    const next = new URLSearchParams(params);
                    next.delete("cursor");
                    update(next);
                  }}
                >
                  First page
                </Button>
                <Button
                  variant="outline"
                  disabled={!page.pagination.hasMore}
                  onClick={() => {
                    const next = new URLSearchParams(params);
                    if (page.pagination.nextCursor) next.set("cursor", page.pagination.nextCursor);
                    update(next);
                  }}
                >
                  Next page
                </Button>
                <span className="text-xs text-muted-foreground">
                  Use the browser Back button for the previous page.
                </span>
              </div>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
