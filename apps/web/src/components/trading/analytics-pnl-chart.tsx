import * as React from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  Rectangle,
  ReferenceLine,
  XAxis,
  YAxis,
} from "recharts";
import type { BarShapeProps } from "recharts";
import type { TraderAnalyticsDailyPoint } from "@propfirm/contracts/trading";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@propfirm/ui/components/card";
import {
  ChartBoundary,
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@propfirm/ui/components/chart";
import { ToggleGroup, ToggleGroupItem } from "@propfirm/ui/components/toggle-group";
import { toAnalyticsChartPoints } from "../../lib/chart-adapter";
import { formatCurrencyForDisplay } from "../../lib/decimal-display";
import { AnalyticsPnl } from "./analytics-kpi-grid";

const chartConfig = {
  value: { label: "Net PnL" },
  positive: { label: "Positive PnL", color: "var(--success)" },
  negative: { label: "Negative PnL", color: "var(--danger)" },
  neutral: { label: "Zero PnL", color: "var(--muted-foreground)" },
} satisfies ChartConfig;
const chartColors = {
  positive: "var(--color-positive)",
  negative: "var(--color-negative)",
  neutral: "var(--color-neutral)",
};

function DailyPlot({
  points,
  currency,
  mode,
}: {
  readonly points: readonly TraderAnalyticsDailyPoint[];
  readonly currency: string;
  readonly mode: "bar" | "line";
}) {
  const data = React.useMemo(() => toAnalyticsChartPoints(points, chartColors), [points]);
  const Plot = mode === "bar" ? BarChart : LineChart;
  return (
    <ChartContainer
      config={chartConfig}
      aria-hidden="true"
      className="h-80 w-full min-w-0 aspect-auto"
    >
      <Plot
        data={data}
        accessibilityLayer={false}
        margin={{ top: 12, right: 8, bottom: 0, left: 0 }}
      >
        <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 6" />
        <XAxis
          dataKey="time"
          tickLine={false}
          axisLine={false}
          tickMargin={10}
          minTickGap={28}
          tick={{ fill: "var(--muted-foreground)" }}
          tickFormatter={(value: string) => value.slice(5)}
        />
        <YAxis
          tickLine={false}
          axisLine={false}
          width={60}
          tickMargin={8}
          tickCount={5}
          tick={{ fill: "var(--muted-foreground)" }}
        />
        <ReferenceLine y={0} stroke="var(--border-strong)" />
        <ChartTooltip
          cursor={false}
          isAnimationActive={false}
          content={({ active, label, payload }) => {
            const point = points.find((item) => item.date === label);
            if (point === undefined) return null;
            // Ignore Recharts' lossy numeric value. The tooltip reads only the original decimal.
            return (
              <ChartTooltipContent
                active={active}
                payload={payload}
                label={label}
                labelFormatter={() => (
                  <>
                    <time dateTime={point.date}>{point.date} · UTC</time>
                    <p className="text-muted-foreground">
                      {point.tradeCount} closed {point.tradeCount === 1 ? "trade" : "trades"}
                    </p>
                  </>
                )}
                formatter={() => (
                  <>
                    <span className="text-muted-foreground">Net PnL</span>
                    <AnalyticsPnl value={point.netRealizedPnl} currency={currency} />
                  </>
                )}
              />
            );
          }}
        />
        {mode === "line" ? (
          <Line
            dataKey="value"
            name="Net PnL"
            type="linear"
            stroke="var(--brand)"
            strokeWidth={2.5}
            dot={{ r: 3, fill: "var(--card)", strokeWidth: 2 }}
            activeDot={{ r: 5, fill: "var(--brand)", stroke: "var(--card)", strokeWidth: 2 }}
            isAnimationActive={false}
          />
        ) : (
          <Bar
            dataKey="value"
            name="Net PnL"
            maxBarSize={56}
            isAnimationActive={false}
            shape={(props: BarShapeProps) => (
              <Rectangle
                x={props.x}
                y={props.y}
                width={props.width}
                height={props.height}
                radius={5}
                fill={data[props.index]?.color}
              />
            )}
          />
        )}
      </Plot>
    </ChartContainer>
  );
}

export function AnalyticsPnlChart({
  points,
  netRealizedPnl,
  currency,
}: {
  readonly points: readonly TraderAnalyticsDailyPoint[];
  readonly netRealizedPnl: string;
  readonly currency: string;
}) {
  const summaryId = React.useId();
  const [mode, setMode] = React.useState<"bar" | "line">("bar");

  return (
    <Card aria-label="Daily PnL" className="workspace-chart-card min-w-0">
      <CardHeader>
        <CardTitle asChild>
          <h2>Daily PnL</h2>
        </CardTitle>
        <CardDescription>Net realized PnL on actual trading days · UTC</CardDescription>
        <CardAction>
          <ToggleGroup
            type="single"
            size="sm"
            value={mode}
            aria-label="Daily PnL chart style"
            onValueChange={(value) => {
              if (value === "bar" || value === "line") setMode(value);
            }}
          >
            <ToggleGroupItem value="bar" aria-label="Show PnL bars" className="min-h-11">
              Bars
            </ToggleGroupItem>
            <ToggleGroupItem value="line" aria-label="Show PnL line" className="min-h-11">
              Line
            </ToggleGroupItem>
          </ToggleGroup>
        </CardAction>
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-3">
        <p id={summaryId} className="sr-only">
          Daily net PnL for {points.length} trading days. Total net PnL:{" "}
          {formatCurrencyForDisplay(netRealizedPnl, currency)}. Exact values are available in Daily
          values.
        </p>
        <figure aria-describedby={summaryId} className="min-w-0">
          {points.length === 0 ? (
            <p role="status" className="text-sm text-muted-foreground">
              No daily values available.
            </p>
          ) : (
            <ChartBoundary
              fallback={
                <p
                  role="status"
                  className="flex h-72 items-center justify-center text-sm text-muted-foreground"
                >
                  The daily chart is unavailable. Refresh to try again.
                </p>
              }
            >
              <DailyPlot points={points} currency={currency} mode={mode} />
            </ChartBoundary>
          )}
        </figure>
        <details>
          <summary className="min-h-11 cursor-pointer rounded-md py-3 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring">
            Daily values
          </summary>
          <div className="max-h-64 overflow-auto">
            <table aria-label="Daily PnL values" className="w-full text-sm">
              <thead className="text-caption text-muted-foreground">
                <tr>
                  <th scope="col" className="py-2 text-left font-medium">
                    Trading day (UTC)
                  </th>
                  <th scope="col" className="py-2 text-right font-medium">
                    Trades
                  </th>
                  <th scope="col" className="py-2 text-right font-medium">
                    Net PnL
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {points.map((point) => (
                  <tr key={point.date}>
                    <th scope="row" className="py-2 text-left font-medium">
                      {point.date}
                    </th>
                    <td className="numeric px-2 py-2 text-right">{point.tradeCount}</td>
                    <td className="py-2 text-right">
                      <AnalyticsPnl value={point.netRealizedPnl} currency={currency} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      </CardContent>
    </Card>
  );
}
