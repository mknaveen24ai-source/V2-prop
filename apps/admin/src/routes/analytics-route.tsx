import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { ArrowUpRight, Database, Download, RefreshCw } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import { Badge } from "@propfirm/ui/components/badge";
import { Button } from "@propfirm/ui/components/button";
import { Input } from "@propfirm/ui/components/input";
import { AnalyticsDashboard } from "../components/analytics-dashboard";
import { ResourcePanel } from "../components/ui";
import { useResource } from "../hooks/use-resource";
import {
  adminAnalytics,
  adminAnalyticsCsv,
  type AdminAnalytics,
  type AdminAnalyticsGroup,
  type AdminAnalyticsMetric,
  type AdminMetricUnit,
} from "../lib/insights-api";
import {
  analyticsGroupLabels,
  analyticsMetricPath,
  isAnalyticsGroup,
} from "../lib/analytics-navigation";

function metricValue(metric: AdminAnalyticsMetric) {
  if (metric.value === null)
    return (
      <span className="text-muted-foreground">
        {metric.status === "NOT_APPLICABLE" ? "Not applicable" : "No data"}
      </span>
    );
  const prefix = metric.unit === "USD" ? "USD " : "";
  const suffix = metric.unit === "PERCENT" ? "%" : metric.unit === "SECONDS" ? " s" : "";
  return (
    <span className="font-mono font-semibold tabular-nums">
      {prefix}
      {metric.value}
      {suffix}
    </span>
  );
}

function unitLabel(unit: AdminMetricUnit): string {
  return unit === "UNITS" ? "units" : unit.toLowerCase();
}

function MetricLedger({
  metrics,
  window,
}: {
  metrics: readonly AdminAnalyticsMetric[];
  window: AdminAnalytics["window"];
}) {
  return (
    <div
      className="overflow-x-auto rounded-lg border border-border bg-card"
      role="region"
      aria-label="Authoritative metric ledger"
      tabIndex={0}
    >
      <table className="w-full min-w-[880px] border-collapse text-left text-sm">
        <thead className="bg-background-secondary text-xs text-muted-foreground">
          <tr>
            <th scope="col" className="w-[28%] px-4 py-3 font-medium">
              Measure
            </th>
            <th scope="col" className="w-[16%] px-4 py-3 font-medium">
              Exact value
            </th>
            <th scope="col" className="px-4 py-3 font-medium">
              Source and definition
            </th>
            <th scope="col" className="w-36 px-4 py-3 font-medium">
              Mapped view
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {metrics.map((metric) => (
            <tr key={metric.id} className="align-top hover:bg-accent/35">
              <th scope="row" className="px-4 py-3 font-medium">
                {metric.name}
                <span className="mt-1 block font-mono text-[11px] font-normal text-muted-foreground">
                  {metric.id} · {unitLabel(metric.unit)}
                </span>
              </th>
              <td className="px-4 py-3">{metricValue(metric)}</td>
              <td className="px-4 py-3">
                <p>{metric.businessQuestion}</p>
                <details className="mt-2 text-xs text-muted-foreground">
                  <summary className="cursor-pointer font-medium text-foreground-secondary outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    Audit definition
                  </summary>
                  <dl className="mt-2 grid gap-2 border-l border-border pl-3">
                    <div>
                      <dt className="font-semibold text-foreground-secondary">Formula</dt>
                      <dd>{metric.formula}</dd>
                    </div>
                    <div>
                      <dt className="font-semibold text-foreground-secondary">Source</dt>
                      <dd className="font-mono">{metric.source}</dd>
                    </div>
                    <div>
                      <dt className="font-semibold text-foreground-secondary">Date basis</dt>
                      <dd>{metric.dateBasis}</dd>
                    </div>
                    <div>
                      <dt className="font-semibold text-foreground-secondary">Timezone</dt>
                      <dd>{metric.timezone}</dd>
                    </div>
                    <div>
                      <dt className="font-semibold text-foreground-secondary">Exclusions</dt>
                      <dd>{metric.exclusions}</dd>
                    </div>
                    <div>
                      <dt className="font-semibold text-foreground-secondary">Empty state</dt>
                      <dd>{metric.emptyBehavior}</dd>
                    </div>
                  </dl>
                </details>
              </td>
              <td className="px-4 py-3">
                <Link
                  to={analyticsMetricPath(metric, window)}
                  className="inline-flex min-h-11 items-center gap-1 text-xs font-semibold underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                  aria-label={`Open mapped view for ${metric.name}`}
                >
                  Open view <ArrowUpRight size={13} aria-hidden="true" />
                </Link>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function AnalyticsRoute() {
  const [params, setParams] = useSearchParams();
  const from = params.get("from") ?? "";
  const to = params.get("to") ?? "";
  const requestedGroup = params.get("domain");
  const selectedGroup: AdminAnalyticsGroup = isAnalyticsGroup(requestedGroup)
    ? requestedGroup
    : "EXECUTIVE";
  const [draftFrom, setDraftFrom] = useState(from);
  const [draftTo, setDraftTo] = useState(to);
  useEffect(() => {
    setDraftFrom(from);
    setDraftTo(to);
  }, [from, to]);
  const load = useCallback(
    (signal: AbortSignal) =>
      adminAnalytics(
        {
          ...(from === "" ? {} : { from }),
          ...(to === "" ? {} : { to }),
        },
        signal,
      ),
    [from, to],
  );
  const resource = useResource(load);
  const selected = useMemo(
    () => resource.data?.groups.find((group) => group.id === selectedGroup),
    [resource.data, selectedGroup],
  );

  function applyWindow(event: FormEvent) {
    event.preventDefault();
    const next = new URLSearchParams(params);
    next.set("domain", selectedGroup);
    if (draftFrom === "") next.delete("from");
    else next.set("from", draftFrom);
    if (draftTo === "") next.delete("to");
    else next.set("to", draftTo);
    setParams(next);
  }

  function exportCatalog() {
    if (resource.data === null) return;
    const blob = new Blob([adminAnalyticsCsv(resource.data)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `pipzora-admin-analytics-${resource.data.window.from}-${resource.data.window.to}.csv`;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  }

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm font-medium text-foreground-secondary">Evidence console</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">
            Business analytics
          </h1>
          <p className="mt-2 max-w-3xl text-sm text-muted-foreground">
            Server-computed operational, financial, trading, and risk measures. Every value keeps
            its formula, durable source, UTC date basis, exclusions, and empty-state meaning.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            onClick={exportCatalog}
            disabled={resource.loading || resource.data === null}
          >
            <Download aria-hidden="true" /> Export catalog
          </Button>
          <Button variant="outline" onClick={resource.reload} disabled={resource.loading}>
            <RefreshCw aria-hidden="true" /> Refresh
          </Button>
        </div>
      </div>

      <form
        onSubmit={applyWindow}
        className="grid gap-3 rounded-lg border border-border bg-card p-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end"
      >
        <label className="space-y-2 text-sm font-medium">
          From date (UTC)
          <Input
            type="date"
            value={draftFrom}
            max={draftTo || undefined}
            onChange={(event) => setDraftFrom(event.target.value)}
          />
        </label>
        <label className="space-y-2 text-sm font-medium">
          Through date (UTC)
          <Input
            type="date"
            value={draftTo}
            min={draftFrom || undefined}
            onChange={(event) => setDraftTo(event.target.value)}
          />
        </label>
        <Button type="submit" disabled={Boolean(draftFrom && draftTo && draftFrom > draftTo)}>
          Apply window
        </Button>
      </form>

      <ResourcePanel loading={resource.loading} error={resource.error} onRetry={resource.reload}>
        {resource.data && (
          <>
            <section
              aria-label="Analytics provenance"
              className="grid gap-px overflow-hidden rounded-lg border border-border bg-border sm:grid-cols-3"
            >
              <div className="bg-card p-4">
                <p className="text-xs font-medium text-muted-foreground">Catalog coverage</p>
                <p className="mt-1 font-mono text-xl font-semibold tabular-nums">
                  {resource.data.metricCount} measures
                </p>
              </div>
              <div className="bg-card p-4">
                <p className="text-xs font-medium text-muted-foreground">UTC window</p>
                <p className="mt-1 font-mono text-sm font-semibold">
                  {resource.data.window.from} → {resource.data.window.to}
                </p>
              </div>
              <div className="bg-card p-4">
                <p className="text-xs font-medium text-muted-foreground">Freshness</p>
                <p className="mt-1 flex items-center gap-2 text-sm font-semibold">
                  <Database size={15} aria-hidden="true" /> Live database query
                </p>
                <time
                  dateTime={resource.data.dataAsOf}
                  className="mt-1 block text-xs text-muted-foreground"
                >
                  {new Date(resource.data.dataAsOf).toLocaleString()}
                </time>
              </div>
            </section>

            <AnalyticsDashboard analytics={resource.data} />

            <section aria-labelledby="metric-ledger-heading" className="space-y-3">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h2 id="metric-ledger-heading" className="text-lg font-semibold">
                    Metric ledger
                  </h2>
                  <p className="text-sm text-muted-foreground">
                    Null is shown explicitly; zero appears only when the server proves an empty
                    matching cohort.
                  </p>
                </div>
                <label className="min-w-56 space-y-1 text-xs font-medium">
                  Domain
                  <select
                    aria-label="Analytics domain"
                    className="admin-select"
                    value={selectedGroup}
                    onChange={(event) => {
                      const next = new URLSearchParams(params);
                      next.set("domain", event.target.value);
                      setParams(next, { replace: true });
                    }}
                  >
                    {resource.data.groups.map((group) => (
                      <option key={group.id} value={group.id}>
                        {analyticsGroupLabels[group.id]} ({group.metrics.length})
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="flex flex-wrap gap-2" aria-label="Available analytics domains">
                {resource.data.groups.map((group) => (
                  <Badge
                    key={group.id}
                    variant={group.id === selectedGroup ? "default" : "outline"}
                  >
                    {analyticsGroupLabels[group.id]} · {group.metrics.length}
                  </Badge>
                ))}
              </div>
              {selected && (
                <MetricLedger metrics={selected.metrics} window={resource.data.window} />
              )}
            </section>

            <section aria-labelledby="daily-series-heading" className="space-y-3">
              <div>
                <h2 id="daily-series-heading" className="text-lg font-semibold">
                  Daily authoritative series
                </h2>
                <p className="text-sm text-muted-foreground">
                  Calendar-complete UTC rows; missing activity is returned by the server as zero.
                </p>
              </div>
              <div
                className="max-h-96 overflow-auto rounded-lg border border-border bg-card"
                role="region"
                aria-label="Daily analytics series"
                tabIndex={0}
              >
                <table className="w-full min-w-[640px] border-collapse text-left text-sm">
                  <thead className="sticky top-0 bg-background-secondary text-xs text-muted-foreground">
                    <tr>
                      <th className="px-4 py-3 font-medium" scope="col">
                        UTC date
                      </th>
                      <th className="px-4 py-3 font-medium" scope="col">
                        Settled sales
                      </th>
                      <th className="px-4 py-3 font-medium" scope="col">
                        Closed net P&amp;L
                      </th>
                      <th className="px-4 py-3 font-medium" scope="col">
                        Risk breaches
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {resource.data.series.daily.map((row) => (
                      <tr key={row.date}>
                        <th scope="row" className="px-4 py-3 font-mono font-medium">
                          {row.date}
                        </th>
                        <td className="px-4 py-3 font-mono tabular-nums">
                          USD {row.grossSettledSales}
                        </td>
                        <td className="px-4 py-3 font-mono tabular-nums">USD {row.netClosedPnl}</td>
                        <td className="px-4 py-3 font-mono tabular-nums">{row.riskBreaches}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <section aria-labelledby="symbol-breakdown-heading" className="space-y-3">
              <div>
                <h2 id="symbol-breakdown-heading" className="text-lg font-semibold">
                  Closed trading by symbol
                </h2>
                <p className="text-sm text-muted-foreground">
                  Up to 25 symbols, ranked by closed-position count in the selected window.
                </p>
              </div>
              <div className="overflow-x-auto rounded-lg border border-border bg-card">
                <table className="w-full min-w-[560px] border-collapse text-left text-sm">
                  <thead className="bg-background-secondary text-xs text-muted-foreground">
                    <tr>
                      <th className="px-4 py-3 font-medium" scope="col">
                        Symbol
                      </th>
                      <th className="px-4 py-3 font-medium" scope="col">
                        Closed trades
                      </th>
                      <th className="px-4 py-3 font-medium" scope="col">
                        Net P&amp;L
                      </th>
                      <th className="px-4 py-3 font-medium" scope="col">
                        Win rate
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {resource.data.breakdowns.tradingBySymbol.map((row) => (
                      <tr key={row.symbol}>
                        <th scope="row" className="px-4 py-3 font-mono font-medium">
                          {row.symbol}
                        </th>
                        <td className="px-4 py-3 font-mono tabular-nums">{row.closedTrades}</td>
                        <td className="px-4 py-3 font-mono tabular-nums">USD {row.netClosedPnl}</td>
                        <td className="px-4 py-3 font-mono tabular-nums">
                          {row.winRate === null ? "No data" : `${row.winRate}%`}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {resource.data.breakdowns.tradingBySymbol.length === 0 && (
                  <p className="p-6 text-sm text-muted-foreground">
                    No closed positions exist in this UTC window.
                  </p>
                )}
              </div>
            </section>
          </>
        )}
      </ResourcePanel>
    </>
  );
}
