import { useMemo } from "react";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from "@propfirm/ui/components/card";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@propfirm/ui/components/tabs";
import { Empty, EmptyHeader, EmptyTitle, EmptyDescription } from "@propfirm/ui/components/empty";
import { ChartContainer, ChartTooltip } from "@propfirm/ui/components/chart";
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
const chartConfig = { value: { label: "Value", color: "var(--primary)" } };
interface Point {
  label: string;
  exact: string;
  value: number;
}
// The only decimal -> Number conversion is the chart geometry boundary.
function point(label: string, exact: string | null): Point | null {
  if (exact === null) return null;
  const value = Number(exact);
  return Number.isFinite(value) ? { label, exact, value } : null;
}
function ExactTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: readonly { payload?: Point }[];
}) {
  const item = payload?.[0]?.payload;
  return active && item ? (
    <div className="rounded-lg border border-border bg-popover p-3 text-sm shadow-md">
      <p className="text-muted-foreground">{item.label}</p>
      <p className="font-mono font-semibold tabular-nums">{item.exact}</p>
    </div>
  ) : null;
}
function EvidenceChart({
  title,
  description,
  data,
  area = false,
}: {
  title: string;
  description: string;
  data: Point[];
  area?: boolean;
}) {
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>
        {data.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>No data in this window</EmptyTitle>
              <EmptyDescription>
                Adjust the UTC window or retry when records are available.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <>
            <ChartContainer config={chartConfig} className="h-64 w-full" aria-label={title}>
              {area ? (
                <AreaChart
                  accessibilityLayer
                  data={data}
                  margin={{ left: 8, right: 12, top: 10, bottom: 0 }}
                >
                  <CartesianGrid vertical={false} />
                  <XAxis dataKey="label" tickLine={false} axisLine={false} minTickGap={32} />
                  <YAxis width={68} tickLine={false} axisLine={false} />
                  <ChartTooltip content={<ExactTooltip />} />
                  <Area
                    dataKey="value"
                    type="monotone"
                    stroke="var(--color-value)"
                    fill="var(--color-value)"
                    fillOpacity={0.15}
                    isAnimationActive={false}
                  />
                </AreaChart>
              ) : (
                <BarChart
                  accessibilityLayer
                  data={data}
                  margin={{ left: 8, right: 12, top: 10, bottom: 0 }}
                >
                  <CartesianGrid vertical={false} />
                  <XAxis dataKey="label" tickLine={false} axisLine={false} minTickGap={16} />
                  <YAxis width={68} tickLine={false} axisLine={false} />
                  <ChartTooltip content={<ExactTooltip />} />
                  <Bar
                    dataKey="value"
                    fill="var(--color-value)"
                    radius={[4, 4, 0, 0]}
                    isAnimationActive={false}
                  />
                </BarChart>
              )}
            </ChartContainer>
            <details className="mt-4">
              <summary className="cursor-pointer text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring">
                View exact values
              </summary>
              <div
                className="mt-3 overflow-x-auto"
                tabIndex={0}
                role="region"
                aria-label={`${title} exact values`}
              >
                <table className="w-full text-sm">
                  <caption className="sr-only">{title} exact values</caption>
                  <thead>
                    <tr>
                      <th scope="col" className="p-2 text-left">
                        Measure
                      </th>
                      <th scope="col" className="p-2 text-right">
                        Value
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.map((row) => (
                      <tr key={row.label}>
                        <th scope="row" className="p-2 text-left font-medium">
                          {row.label}
                        </th>
                        <td className="p-2 text-right font-mono tabular-nums">{row.exact}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          </>
        )}
      </CardContent>
    </Card>
  );
}
function MetricCard({ id, metric }: { id: string; metric: AdminAnalyticsMetric | undefined }) {
  return (
    <Card className="min-w-0">
      <CardHeader className="pb-2">
        <CardDescription>{metric?.name ?? id.replaceAll("_", " ")}</CardDescription>
        <CardTitle className="break-words font-mono text-2xl tabular-nums">
          {metric?.value == null
            ? "No data"
            : `${metric.unit === "USD" ? "USD " : ""}${metric.value}${metric.unit === "PERCENT" ? "%" : ""}`}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <p className="text-xs text-muted-foreground">
          {metric?.dateBasis ?? "No recorded measure"}
        </p>
      </CardContent>
    </Card>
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
      const result = point(metric?.name ?? id, metric?.value ?? null);
      return result ? [result] : [];
    });
  const revenue = analytics.series.daily.flatMap((row) => {
    const result = point(row.date, row.grossSettledSales);
    return result ? [result] : [];
  });
  const symbols = analytics.breakdowns.tradingBySymbol.flatMap((row) => {
    const result = point(row.symbol, row.netClosedPnl);
    return result ? [result] : [];
  });
  const sizes = analytics.breakdowns.salesByAccountSize.flatMap((row) => {
    const result = point(
      row.accountSize === null ? "Legacy size unavailable" : `USD ${row.accountSize}`,
      row.revenue,
    );
    return result ? [result] : [];
  });
  return (
    <section aria-label="Business dashboard" className="min-w-0">
      <Tabs defaultValue="platform" className="min-w-0">
        <div className="max-w-full overflow-x-auto pb-2">
          <TabsList aria-label="Dashboard domains" className="h-11 w-max">
            {domains.map((domain) => (
              <TabsTrigger key={domain.id} value={domain.id}>
                {domain.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        {domains.map((domain) => (
          <TabsContent key={domain.id} value={domain.id} className="flex flex-col gap-4">
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {domain.metrics.map((id) => (
                <MetricCard key={id} id={id} metric={metrics.get(id)} />
              ))}
            </div>
            {domain.id === "revenue" ? (
              <div className="grid gap-4 xl:grid-cols-2">
                <EvidenceChart
                  title="Settled revenue over time"
                  description="Completed purchase orders backed by confirmed settlement. Pending and failed payments are excluded."
                  data={revenue}
                  area
                />
                <EvidenceChart
                  title="Sales by account size"
                  description="Settled purchase amounts grouped by purchased account size; each bundle unit is counted once."
                  data={sizes}
                />
              </div>
            ) : domain.id === "trading" ? (
              <EvidenceChart
                title="Top symbols by closed trade count"
                description="Net realized P&L from complete closing execution evidence."
                data={symbols}
              />
            ) : domain.id === "funnel" ? (
              <EvidenceChart
                title="Evaluation milestones"
                description="Counts retain each measure's date basis. These are milestones and current queues, not inferred conversion rates."
                data={metricPoints(domain.metrics)}
              />
            ) : domain.id === "payout" ? (
              <EvidenceChart
                title="Payout queues"
                description="Current status counts. Total paid includes PAID requests only."
                data={metricPoints(domain.metrics.slice(0, 5))}
              />
            ) : domain.id === "risk" ? (
              <EvidenceChart
                title="Risk attention"
                description="Current floor proximity and recorded breaches use the existing server definitions."
                data={metricPoints(domain.metrics)}
              />
            ) : null}
          </TabsContent>
        ))}
      </Tabs>
    </section>
  );
}
