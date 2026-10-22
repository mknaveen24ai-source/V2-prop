import { useCallback, useMemo } from "react";
import { ArrowLeft, ArrowUpRight, Database, RefreshCw } from "lucide-react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { Badge } from "@propfirm/ui/components/badge";
import { Button } from "@propfirm/ui/components/button";
import { EvidenceChart, evidencePoint } from "../components/insights-chart";
import { ResourcePanel } from "../components/ui";
import { useResource } from "../hooks/use-resource";
import {
  analyticsGroupLabels,
  analyticsLedgerPath,
  analyticsMetricPath,
  isAnalyticsGroup,
  operationalAnalyticsTarget,
} from "../lib/analytics-navigation";
import {
  adminAnalytics,
  type AdminAnalytics,
  type AdminAnalyticsGroup,
  type AdminAnalyticsMetric,
} from "../lib/insights-api";

type DailyRow = AdminAnalytics["series"]["daily"][number];

interface DailySeriesMapping {
  readonly label: string;
  readonly read: (row: DailyRow) => string;
  readonly chartRead: (row: DailyRow) => string;
}

const dailySeriesMappings: Readonly<Record<string, DailySeriesMapping>> = {
  gross_settled_sales: {
    label: "Settled sales",
    read: (row) => `USD ${row.grossSettledSales}`,
    chartRead: (row) => row.grossSettledSales,
  },
  net_closed_pnl: {
    label: "Closed net P&L",
    read: (row) => `USD ${row.netClosedPnl}`,
    chartRead: (row) => row.netClosedPnl,
  },
  breaches: {
    label: "Risk breaches",
    read: (row) => row.riskBreaches,
    chartRead: (row) => row.riskBreaches,
  },
};

function metricDisplayValue(metric: AdminAnalyticsMetric): string {
  if (metric.value === null)
    return metric.status === "NOT_APPLICABLE" ? "Not applicable" : "No data";
  const prefix = metric.unit === "USD" ? "USD " : "";
  const suffix = metric.unit === "PERCENT" ? "%" : metric.unit === "SECONDS" ? " s" : "";
  return `${prefix}${metric.value}${suffix}`;
}

function findMetric(data: AdminAnalytics | null, metricId: string): AdminAnalyticsMetric | null {
  if (data === null) return null;
  for (const group of data.groups) {
    const metric = group.metrics.find((candidate) => candidate.id === metricId);
    if (metric !== undefined) return metric;
  }
  return null;
}

export function AnalyticsMetricRoute() {
  const { metricId = "" } = useParams();
  const [params] = useSearchParams();
  const from = params.get("from") ?? "";
  const to = params.get("to") ?? "";
  const requestedGroup = params.get("domain");
  const fallbackGroup: AdminAnalyticsGroup = isAnalyticsGroup(requestedGroup)
    ? requestedGroup
    : "EXECUTIVE";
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
  const metric = useMemo(() => findMetric(resource.data, metricId), [metricId, resource.data]);
  const related = useMemo(() => {
    if (resource.data === null || metric === null) return [];
    return (
      resource.data.groups
        .find((group) => group.id === metric.group)
        ?.metrics.filter((candidate) => candidate.id !== metric.id)
        .slice(0, 6) ?? []
    );
  }, [metric, resource.data]);
  const backTarget =
    resource.data === null
      ? "/analytics"
      : analyticsLedgerPath(metric?.group ?? fallbackGroup, resource.data.window);
  const operationalTarget = operationalAnalyticsTarget(metric?.drilldown ?? null);
  const dailySeries = dailySeriesMappings[metric?.id ?? ""];
  const resolvedWindow = resource.data?.window;

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          to={backTarget}
          className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-foreground-secondary underline-offset-4 hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ArrowLeft aria-hidden="true" /> Back to analytics
        </Link>
        <Button variant="outline" onClick={resource.reload} disabled={resource.loading}>
          <RefreshCw aria-hidden="true" /> Refresh
        </Button>
      </div>

      <ResourcePanel loading={resource.loading} error={resource.error} onRetry={resource.reload}>
        {resource.data !== null && metric !== null ? (
          <>
            <section
              aria-labelledby="analytics-metric-title"
              className="overflow-hidden rounded-2xl border border-border bg-card"
            >
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-background-secondary px-5 py-3">
                <p className="text-xs font-semibold text-foreground-secondary">
                  Mapped evidence · {analyticsGroupLabels[metric.group]}
                </p>
                <Badge
                  variant={
                    metric.status === "AVAILABLE"
                      ? "success"
                      : metric.status === "NO_DATA"
                        ? "warning"
                        : "outline"
                  }
                >
                  {metric.status.replaceAll("_", " ")}
                </Badge>
              </div>
              <div className="grid lg:grid-cols-[minmax(0,1fr)_18rem]">
                <div className="min-w-0 p-5 sm:p-6">
                  <h1
                    id="analytics-metric-title"
                    className="text-balance text-2xl font-semibold tracking-tight sm:text-3xl"
                  >
                    {metric.name}
                  </h1>
                  <p className="mt-2 max-w-3xl text-pretty text-sm text-muted-foreground">
                    {metric.businessQuestion}
                  </p>
                  <div className="mt-7">
                    <p className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                      Exact server value
                    </p>
                    <p className="admin-break mt-2 font-mono text-4xl font-semibold tracking-tight tabular-nums sm:text-5xl">
                      {metricDisplayValue(metric)}
                    </p>
                    <p className="mt-2 font-mono text-xs text-muted-foreground">
                      {metric.id} · {metric.unit.toLowerCase()}
                    </p>
                  </div>
                </div>
                <dl className="grid content-start gap-px border-t border-border bg-border lg:border-l lg:border-t-0">
                  <div className="bg-card p-4">
                    <dt className="text-xs font-medium text-muted-foreground">UTC window</dt>
                    <dd className="mt-1 font-mono text-sm font-semibold tabular-nums">
                      {resource.data.window.from} → {resource.data.window.to}
                    </dd>
                  </div>
                  <div className="bg-card p-4">
                    <dt className="text-xs font-medium text-muted-foreground">Freshness</dt>
                    <dd className="mt-1 flex items-center gap-2 text-sm font-semibold">
                      <Database size={15} aria-hidden="true" /> Live database query
                    </dd>
                    <dd className="mt-1 text-xs text-muted-foreground">
                      <time dateTime={resource.data.dataAsOf}>
                        {new Date(resource.data.dataAsOf).toLocaleString()}
                      </time>
                    </dd>
                  </div>
                  <div className="bg-card p-4">
                    <dt className="text-xs font-medium text-muted-foreground">Date basis</dt>
                    <dd className="mt-1 text-sm">{metric.dateBasis}</dd>
                  </div>
                </dl>
              </div>
            </section>

            <div className="grid gap-4 xl:grid-cols-2">
              <section
                aria-labelledby="metric-definition-heading"
                className="rounded-2xl border border-border bg-card p-5"
              >
                <h2 id="metric-definition-heading" className="text-lg font-semibold">
                  Authoritative definition
                </h2>
                <dl className="mt-4 grid gap-4 text-sm">
                  <div>
                    <dt className="text-xs font-semibold text-muted-foreground">Formula</dt>
                    <dd className="mt-1">{metric.formula}</dd>
                  </div>
                  <div>
                    <dt className="text-xs font-semibold text-muted-foreground">Durable source</dt>
                    <dd className="admin-break mt-1 font-mono text-xs">{metric.source}</dd>
                  </div>
                  <div>
                    <dt className="text-xs font-semibold text-muted-foreground">Exclusions</dt>
                    <dd className="mt-1">{metric.exclusions}</dd>
                  </div>
                  <div>
                    <dt className="text-xs font-semibold text-muted-foreground">Empty state</dt>
                    <dd className="mt-1">{metric.emptyBehavior}</dd>
                  </div>
                </dl>
              </section>

              <section
                aria-labelledby="metric-mapping-heading"
                className="rounded-2xl border border-border bg-card p-5"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h2 id="metric-mapping-heading" className="text-lg font-semibold">
                    View mapping
                  </h2>
                  <Badge variant="success">Evidence view active</Badge>
                </div>
                <p className="mt-3 text-sm text-muted-foreground">
                  This route keeps the metric, UTC cohort, exact value, and audit definition
                  together in one shareable admin view.
                </p>
                <dl className="mt-4 grid gap-4 text-sm">
                  <div>
                    <dt className="text-xs font-semibold text-muted-foreground">
                      Catalog destination
                    </dt>
                    <dd className="admin-break mt-1 font-mono text-xs">
                      {metric.drilldown ?? "Evidence view only"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs font-semibold text-muted-foreground">Applied filters</dt>
                    <dd className="mt-1">
                      {metric.filters.length === 0
                        ? "Current durable state"
                        : metric.filters.join(", ")}
                    </dd>
                  </div>
                </dl>
                {operationalTarget !== null ? (
                  <Button asChild variant="outline" className="mt-5">
                    <Link to={operationalTarget}>
                      Open source module <ArrowUpRight aria-hidden="true" />
                    </Link>
                  </Button>
                ) : (
                  <p className="mt-5 rounded-md border border-border bg-background-secondary p-3 text-xs text-foreground-secondary">
                    This evidence page is the registered admin destination for the measure; the
                    catalog path remains visible above for audit traceability.
                  </p>
                )}
              </section>
            </div>

            {dailySeries !== undefined ? (
              <section aria-labelledby="mapped-series-heading" className="space-y-3">
                <div>
                  <h2 id="mapped-series-heading" className="text-lg font-semibold">
                    Daily mapped evidence
                  </h2>
                  <p className="text-sm text-muted-foreground">
                    Calendar-complete UTC values for {dailySeries.label.toLowerCase()} in this exact
                    window.
                  </p>
                </div>
                <EvidenceChart
                  title={`${dailySeries.label} · daily`}
                  description={`Recorded ${dailySeries.label.toLowerCase()} by UTC day for this exact window.`}
                  data={resource.data.series.daily.flatMap((row) => {
                    const point = evidencePoint(row.date, dailySeries.chartRead(row));
                    return point ? [point] : [];
                  })}
                  unit={metric.unit === "USD" ? "USD" : "Count"}
                  area={metric.unit === "USD"}
                />
                <div
                  className="max-h-96 overflow-auto rounded-2xl border border-border bg-card"
                  role="region"
                  aria-label={`Daily ${dailySeries.label.toLowerCase()} evidence`}
                  tabIndex={0}
                >
                  <table className="w-full min-w-[32rem] border-collapse text-left text-sm">
                    <thead className="sticky top-0 bg-background-secondary text-xs text-muted-foreground">
                      <tr>
                        <th scope="col" className="px-4 py-3 font-medium">
                          UTC date
                        </th>
                        <th scope="col" className="px-4 py-3 font-medium">
                          {dailySeries.label}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {resource.data.series.daily.map((row) => (
                        <tr key={row.date}>
                          <th scope="row" className="px-4 py-3 font-mono font-medium">
                            {row.date}
                          </th>
                          <td className="px-4 py-3 font-mono font-semibold tabular-nums">
                            {dailySeries.read(row)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            ) : null}

            {metric.group === "TRADING" ? (
              <section aria-labelledby="mapped-symbols-heading" className="space-y-3">
                <div>
                  <h2 id="mapped-symbols-heading" className="text-lg font-semibold">
                    Trading context by symbol
                  </h2>
                  <p className="text-sm text-muted-foreground">
                    The authoritative symbol breakdown returned with this analytics snapshot.
                  </p>
                </div>
                <div className="overflow-x-auto rounded-2xl border border-border bg-card">
                  <table className="w-full min-w-[35rem] border-collapse text-left text-sm">
                    <thead className="bg-background-secondary text-xs text-muted-foreground">
                      <tr>
                        <th scope="col" className="px-4 py-3 font-medium">
                          Symbol
                        </th>
                        <th scope="col" className="px-4 py-3 font-medium">
                          Closed trades
                        </th>
                        <th scope="col" className="px-4 py-3 font-medium">
                          Net P&amp;L
                        </th>
                        <th scope="col" className="px-4 py-3 font-medium">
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
                          <td className="px-4 py-3 font-mono tabular-nums">
                            USD {row.netClosedPnl}
                          </td>
                          <td className="px-4 py-3 font-mono tabular-nums">
                            {row.winRate === null ? "No data" : `${row.winRate}%`}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {resource.data.breakdowns.tradingBySymbol.length === 0 ? (
                    <p className="p-5 text-sm text-muted-foreground">
                      No closed positions exist in this UTC window.
                    </p>
                  ) : null}
                </div>
              </section>
            ) : null}

            {related.length > 0 && resolvedWindow !== undefined ? (
              <section aria-labelledby="related-metrics-heading" className="space-y-3">
                <div>
                  <h2 id="related-metrics-heading" className="text-lg font-semibold">
                    Related {analyticsGroupLabels[metric.group].toLowerCase()} measures
                  </h2>
                  <p className="text-sm text-muted-foreground">
                    Move between measures without losing the current UTC window.
                  </p>
                </div>
                <div className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-card">
                  {related.map((candidate) => (
                    <Link
                      key={candidate.id}
                      to={analyticsMetricPath(candidate, resolvedWindow)}
                      className="flex min-h-14 items-center justify-between gap-4 px-4 py-3 hover:bg-accent/35 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    >
                      <span className="min-w-0">
                        <span className="block text-sm font-semibold">{candidate.name}</span>
                        <span className="admin-break mt-1 block font-mono text-xs text-muted-foreground">
                          {candidate.id}
                        </span>
                      </span>
                      <span className="shrink-0 font-mono text-sm font-semibold tabular-nums">
                        {metricDisplayValue(candidate)}
                      </span>
                    </Link>
                  ))}
                </div>
              </section>
            ) : null}
          </>
        ) : resource.data !== null ? (
          <section className="rounded-2xl border border-border bg-card p-6">
            <p className="text-sm font-medium text-foreground-secondary">Analytics metric</p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight">Metric not found</h1>
            <p className="mt-2 max-w-2xl text-sm text-muted-foreground">
              The requested metric is not present in the current server catalog. Return to the
              ledger to choose an available measure.
            </p>
            <Button asChild variant="outline" className="mt-5">
              <Link to={backTarget}>Open metric ledger</Link>
            </Button>
          </section>
        ) : null}
      </ResourcePanel>
    </>
  );
}
