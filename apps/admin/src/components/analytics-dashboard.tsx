import { useMemo } from "react";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@propfirm/ui/components/tabs";
import { EvidenceChart, evidencePoint } from "./insights-chart";
import type { AdminAnalytics, AdminAnalyticsMetric } from "../lib/insights-api";

const domains = [
  {
    id: "platform",
    label: "Platform",
    metrics: [
      "active_traders",
      "active_challenges",
      "active_funded_accounts",
      "new_accounts",
      "closed_accounts",
      "failed_accounts",
    ],
  },
  {
    id: "revenue",
    label: "Revenue",
    metrics: ["gross_settled_sales", "paid_order_count", "average_order_value"],
  },
  {
    id: "funnel",
    label: "Evaluation funnel",
    metrics: [
      "purchased_evaluations",
      "started_evaluations",
      "target_reached_evaluations",
      "pending_challenge_reviews",
      "passed_challenges",
      "failed_challenges",
      "kyc_approved",
      "active_funded_accounts",
    ],
  },
  {
    id: "trading",
    label: "Trader performance",
    metrics: ["net_closed_pnl", "trade_win_rate", "closed_trades"],
  },
  {
    id: "risk",
    label: "Risk",
    metrics: ["near_daily_floor", "near_overall_floor", "breaches", "recorded_liquidations"],
  },
  {
    id: "payout",
    label: "Payout",
    metrics: [
      "payout_requested",
      "payout_approved",
      "payout_processing",
      "payout_paid",
      "payout_rejected",
      "total_payout_completed",
    ],
  },
] as const;
const domainDescriptions: Record<string, string> = {
  platform: "A clear view of account activity and the current platform footprint.",
  revenue: "Settled sales, order activity, and the account sizes behind them.",
  funnel: "Follow evaluation milestones, reviews, and funded account activity.",
  trading: "Realized trading outcomes, daily performance, and symbol context.",
  risk: "Floor proximity, recorded breaches, and liquidation evidence.",
  payout: "Track requests through the current payout lifecycle.",
};

function MetricCard({
  id,
  metric,
  featured = false,
}: {
  id: string;
  metric: AdminAnalyticsMetric | undefined;
  featured?: boolean;
}) {
  return (
    <article
      className={`min-w-0 rounded-2xl border p-4 sm:p-5 ${featured ? "border-primary/20 bg-primary/6" : "border-border bg-card"}`}
    >
      <p className="text-xs font-medium text-muted-foreground">
        {metric?.name ?? id.replaceAll("_", " ")}
      </p>
      <p
        className={`mt-3 break-words font-mono font-semibold tracking-tight tabular-nums ${featured ? "text-3xl" : "text-2xl"}`}
      >
        {metric?.value == null
          ? "No data"
          : `${metric.unit === "USD" ? "USD " : ""}${metric.value}${metric.unit === "PERCENT" ? "%" : ""}`}
      </p>
      <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
        {metric?.dateBasis ?? "No recorded measure"}
      </p>
    </article>
  );
}
export function AnalyticsDashboard({ analytics }: { analytics: AdminAnalytics }) {
  const metrics = useMemo(
    () =>
      new Map(
        analytics.groups.flatMap((group) =>
          group.metrics.map((metric) => [metric.id, metric] as const),
        ),
      ),
    [analytics.groups],
  );
  const metricPoints = (ids: readonly string[]) =>
    ids.flatMap((id) => {
      const metric = metrics.get(id);
      const result = evidencePoint(metric?.name ?? id, metric?.value ?? null);
      return result ? [result] : [];
    });
  const revenue = analytics.series.daily.flatMap((row) => {
    const result = evidencePoint(row.date, row.grossSettledSales);
    return result ? [result] : [];
  });
  const performance = analytics.series.daily.flatMap((row) => {
    const result = evidencePoint(row.date, row.netClosedPnl);
    return result ? [result] : [];
  });
  const breaches = analytics.series.daily.flatMap((row) => {
    const result = evidencePoint(row.date, row.riskBreaches);
    return result ? [result] : [];
  });
  const symbols = analytics.breakdowns.tradingBySymbol.flatMap((row) => {
    const result = evidencePoint(row.symbol, row.netClosedPnl);
    return result ? [result] : [];
  });
  const sizes = analytics.breakdowns.salesByAccountSize.flatMap((row) => {
    const result = evidencePoint(
      row.accountSize === null ? "Legacy size unavailable" : `USD ${row.accountSize}`,
      row.revenue,
    );
    return result ? [result] : [];
  });
  return (
    <section aria-label="Business dashboard" className="min-w-0 space-y-5">
      <Tabs defaultValue="platform" className="min-w-0 gap-5">
        <div className="max-w-full overflow-x-auto pb-1">
          <TabsList
            aria-label="Dashboard domains"
            className="h-12 w-max rounded-full border border-border bg-background-secondary p-1"
          >
            {domains.map((domain) => (
              <TabsTrigger key={domain.id} value={domain.id} className="rounded-full px-4">
                {domain.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        {domains.map((domain) => (
          <TabsContent key={domain.id} value={domain.id} className="flex flex-col gap-5">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 className="text-xl font-semibold tracking-tight">{domain.label} overview</h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  {domainDescriptions[domain.id]}
                </p>
              </div>
              <span className="text-xs font-medium text-muted-foreground">
                {analytics.window.from} — {analytics.window.to} · UTC
              </span>
            </div>
            <div
              className={`grid gap-3 sm:grid-cols-2 ${domain.metrics.length === 3 ? "xl:grid-cols-[1.4fr_1fr_1fr]" : "xl:grid-cols-3"}`}
            >
              {domain.metrics.map((id, index) => (
                <MetricCard key={id} id={id} metric={metrics.get(id)} featured={index === 0} />
              ))}
            </div>
            {domain.id === "platform" ? (
              <div className="grid min-w-0 gap-5 xl:grid-cols-[1.5fr_1fr]">
                <EvidenceChart
                  title="Settled sales · daily"
                  description="Confirmed settlement across the selected UTC window. Exact sales values remain available below."
                  data={revenue}
                  unit="USD"
                  area
                />
                <EvidenceChart
                  title="Account lifecycle"
                  description="Each count retains its own server-defined cohort and date basis."
                  data={metricPoints(domain.metrics)}
                  unit="Count"
                  horizontal
                />
              </div>
            ) : domain.id === "revenue" ? (
              <div className="grid min-w-0 gap-5 xl:grid-cols-[1.5fr_1fr]">
                <EvidenceChart
                  title="Settled revenue over time"
                  description="Completed purchase orders backed by confirmed settlement. Pending and failed payments are excluded."
                  data={revenue}
                  unit="USD"
                  area
                />
                <EvidenceChart
                  title="Sales by account size"
                  description="Settled purchase amounts grouped by purchased account size; each bundle unit is counted once."
                  data={sizes}
                  unit="USD"
                />
              </div>
            ) : domain.id === "trading" ? (
              <div className="grid min-w-0 gap-5 xl:grid-cols-[1.5fr_1fr]">
                <EvidenceChart
                  title="Realized performance · daily"
                  description="Net closed P&L by UTC day from complete closing evidence."
                  data={performance}
                  unit="USD"
                  area
                />
                <EvidenceChart
                  title="Top symbols by closed trade count"
                  description="Net realized P&L from complete closing execution evidence."
                  data={symbols}
                  unit="USD"
                  horizontal
                />
              </div>
            ) : domain.id === "funnel" ? (
              <EvidenceChart
                title="Evaluation milestones"
                description="Counts retain each measure's date basis. These are milestones and current queues, not inferred conversion rates."
                data={metricPoints(domain.metrics)}
                unit="Count"
                horizontal
              />
            ) : domain.id === "payout" ? (
              <EvidenceChart
                title="Payout queues"
                description="Current status counts. Total paid includes PAID requests only."
                data={metricPoints(domain.metrics.slice(0, 5))}
                unit="Count"
                horizontal
              />
            ) : domain.id === "risk" ? (
              <div className="grid min-w-0 gap-5 xl:grid-cols-[1.5fr_1fr]">
                <EvidenceChart
                  title="Recorded breaches · daily"
                  description="Risk breaches recorded by UTC day in the selected window."
                  data={breaches}
                  unit="Count"
                />
                <EvidenceChart
                  title="Risk attention"
                  description="Current floor proximity and recorded breaches use the existing server definitions."
                  data={metricPoints(domain.metrics)}
                  unit="Count"
                  horizontal
                />
              </div>
            ) : null}
          </TabsContent>
        ))}
      </Tabs>
    </section>
  );
}
