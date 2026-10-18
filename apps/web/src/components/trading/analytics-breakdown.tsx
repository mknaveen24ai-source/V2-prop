import { Bar, BarChart, XAxis, YAxis } from "recharts";
import type {
  TraderAnalyticsDayExtremum,
  TraderAnalyticsDirectionBreakdown,
  TraderAnalyticsSummary,
} from "@propfirm/contracts/trading";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@propfirm/ui/components/card";
import { ChartBoundary, ChartContainer, type ChartConfig } from "@propfirm/ui/components/chart";
import { formatCurrencyForDisplay, formatPercentDecimal } from "../../lib/decimal-display";
import { AnalyticsPnl } from "./analytics-kpi-grid";

function TradeCountBar({
  segments,
  label,
}: {
  readonly segments: readonly { key: string; count: number; color: string }[];
  readonly label: string;
}) {
  const config: ChartConfig = Object.fromEntries(
    segments.map((segment) => [segment.key, { color: segment.color }]),
  );
  const data = [
    { group: "Trades", ...Object.fromEntries(segments.map(({ key, count }) => [key, count])) },
  ];
  return (
    <div
      role="img"
      aria-label={label}
      className="h-3 min-w-0 overflow-hidden rounded-full bg-muted"
    >
      {segments.every((segment) => segment.count === 0) ? null : (
        <ChartBoundary fallback={<span className="sr-only">Trade count chart unavailable.</span>}>
          <ChartContainer
            config={config}
            aria-hidden="true"
            className="h-3 w-full aspect-auto"
            initialDimension={{ width: 320, height: 12 }}
          >
            <BarChart
              data={data}
              layout="vertical"
              accessibilityLayer={false}
              margin={{ top: 0, right: 0, bottom: 0, left: 0 }}
              barSize={12}
            >
              <XAxis type="number" hide />
              <YAxis type="category" dataKey="group" hide />
              {segments.map((segment) => (
                <Bar
                  key={segment.key}
                  dataKey={segment.key}
                  stackId="trades"
                  fill={`var(--color-${segment.key})`}
                  isAnimationActive={false}
                />
              ))}
            </BarChart>
          </ChartContainer>
        </ChartBoundary>
      )}
    </div>
  );
}

export function formatAnalyticsHoldingDuration(seconds: number | null): string {
  if (seconds === null) return "—";
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  const remainder = seconds % 60;
  const parts = [
    days > 0 ? `${days}d` : "",
    hours > 0 ? `${hours}h` : "",
    minutes > 0 ? `${minutes}m` : "",
    remainder > 0 ? `${remainder}s` : "",
  ].filter(Boolean);
  return parts.length === 0 ? "0s" : parts.join(" ");
}

function TradingDay({
  day,
  currency,
}: {
  day: TraderAnalyticsDayExtremum | null;
  currency: string;
}) {
  return (
    <span className="flex min-w-0 flex-col gap-1 text-right">
      <AnalyticsPnl value={day?.netRealizedPnl ?? null} currency={currency} />
      {day === null ? null : (
        <span className="text-caption text-muted-foreground">{day.date} · UTC</span>
      )}
    </span>
  );
}

export function AnalyticsBreakdown({
  summary,
  currency,
}: {
  readonly summary: TraderAnalyticsSummary;
  readonly currency: string;
}) {
  const outcomes = [
    { label: "Wins", count: summary.winningTrades, color: "var(--success)" },
    { label: "Losses", count: summary.losingTrades, color: "var(--danger)" },
    { label: "Breakeven", count: summary.breakevenTrades, color: "var(--muted-foreground)" },
  ];
  const totalOutcomes = outcomes.reduce((total, outcome) => total + outcome.count, 0);
  return (
    <Card aria-label="Outcomes and trading days" className="workspace-chart-card min-w-0">
      <CardHeader>
        <CardTitle asChild>
          <h2>Outcomes & trading days</h2>
        </CardTitle>
        <CardDescription>Closed trade outcomes and daily extremes.</CardDescription>
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-5">
        <div
          aria-hidden="true"
          className="relative mx-auto flex size-44 items-center justify-center"
        >
          <svg viewBox="0 0 160 160" className="absolute inset-0 size-full -rotate-90">
            <circle cx="80" cy="80" r="64" fill="none" stroke="var(--border)" strokeWidth="14" />
            {totalOutcomes === 0
              ? null
              : outcomes.map((outcome, index) => {
                  const length = (outcome.count / totalOutcomes) * 100;
                  const offset =
                    (outcomes.slice(0, index).reduce((total, item) => total + item.count, 0) /
                      totalOutcomes) *
                    100;
                  return outcome.count === 0 ? null : (
                    <circle
                      key={outcome.label}
                      cx="80"
                      cy="80"
                      r="64"
                      fill="none"
                      stroke={outcome.color}
                      strokeWidth="14"
                      pathLength="100"
                      strokeDasharray={`${Math.max(0, length - 1.5)} ${100 - Math.max(0, length - 1.5)}`}
                      strokeDashoffset={-offset}
                    />
                  );
                })}
          </svg>
          <div className="text-center">
            <p className="numeric text-4xl font-semibold tracking-[-0.05em]">
              {summary.totalClosedTrades}
            </p>
            <p className="mt-1 text-caption text-muted-foreground">Closed trades</p>
          </div>
        </div>
        <div className="grid grid-cols-3 gap-3">
          {outcomes.map((outcome) => (
            <div key={outcome.label} className="flex flex-col gap-1">
              <p className="flex items-center gap-1.5 text-caption text-muted-foreground">
                <span
                  aria-hidden="true"
                  className="size-1.5 shrink-0 rounded-full"
                  style={{ backgroundColor: outcome.color }}
                />
                {outcome.label}
              </p>
              <p className="numeric text-xl font-semibold">{outcome.count}</p>
            </div>
          ))}
        </div>
        <TradeCountBar
          label={`${summary.winningTrades} wins, ${summary.losingTrades} losses, ${summary.breakevenTrades} breakeven trades`}
          segments={[
            { key: "wins", count: summary.winningTrades, color: "var(--success)" },
            { key: "losses", count: summary.losingTrades, color: "var(--danger)" },
            { key: "breakeven", count: summary.breakevenTrades, color: "var(--muted-foreground)" },
          ]}
        />
        <dl className="flex min-w-0 flex-col gap-4 text-sm">
          <div className="flex min-w-0 justify-between gap-4">
            <dt className="text-muted-foreground">Win rate</dt>
            <dd className="numeric font-semibold">
              {summary.winRate === null ? "—" : formatPercentDecimal(summary.winRate)}
            </dd>
          </div>
          <div className="flex min-w-0 justify-between gap-4">
            <dt className="text-muted-foreground">Best Day</dt>
            <dd className="min-w-0 font-semibold">
              <TradingDay day={summary.bestTradingDay} currency={currency} />
            </dd>
          </div>
          <div className="flex min-w-0 justify-between gap-4">
            <dt className="text-muted-foreground">Worst Day</dt>
            <dd className="min-w-0 font-semibold">
              <TradingDay day={summary.worstTradingDay} currency={currency} />
            </dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-muted-foreground">Average Holding Duration</dt>
            <dd className="numeric text-right font-semibold">
              {formatAnalyticsHoldingDuration(summary.averageHoldingDurationSeconds)}
            </dd>
          </div>
        </dl>
        <details>
          <summary className="min-h-11 cursor-pointer rounded-md py-3 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring">
            Trade statistics
          </summary>
          <dl className="flex min-w-0 flex-col gap-3 text-sm">
            {[
              { label: "Gross PnL", value: summary.grossRealizedPnl },
              { label: "Average Win", value: summary.averageWin },
              { label: "Average Loss", value: summary.averageLoss },
              { label: "Largest Win", value: summary.largestWin },
              { label: "Largest Loss", value: summary.largestLoss },
              { label: "Expectancy", value: summary.expectancy },
            ].map((metric) => (
              <div key={metric.label} className="flex min-w-0 justify-between gap-4">
                <dt className="text-muted-foreground">{metric.label}</dt>
                <dd className="min-w-0 text-right">
                  <AnalyticsPnl value={metric.value} currency={currency} />
                </dd>
              </div>
            ))}
            <div className="flex min-w-0 justify-between gap-4">
              <dt className="text-muted-foreground">Commission</dt>
              <dd className="numeric min-w-0 overflow-wrap-anywhere text-right">
                {formatCurrencyForDisplay(summary.totalCommission, currency)}
              </dd>
            </div>
            <div className="flex min-w-0 justify-between gap-4">
              <dt className="text-muted-foreground">Swap</dt>
              <dd className="numeric min-w-0 overflow-wrap-anywhere text-right">
                {formatCurrencyForDisplay(summary.totalSwap, currency)}
              </dd>
            </div>
          </dl>
        </details>
      </CardContent>
    </Card>
  );
}

export function AnalyticsDirectionBreakdown({
  direction,
  currency,
}: {
  readonly direction: TraderAnalyticsDirectionBreakdown;
  readonly currency: string;
}) {
  const sides = [
    {
      label: "Long",
      trades: direction.longTrades,
      winRate: direction.longWinRate,
      pnl: direction.longPnl,
    },
    {
      label: "Short",
      trades: direction.shortTrades,
      winRate: direction.shortWinRate,
      pnl: direction.shortPnl,
    },
  ];
  return (
    <Card aria-label="Long vs Short" className="workspace-chart-card min-w-0">
      <CardHeader>
        <CardTitle asChild>
          <h2>Long vs Short</h2>
        </CardTitle>
        <CardDescription>Compare performance by position direction.</CardDescription>
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-5">
        <div className="grid gap-5 sm:grid-cols-2">
          {sides.map((side) => (
            <section
              key={side.label}
              aria-label={side.label}
              className="min-w-0 rounded-xl bg-accent/35 p-4"
            >
              <h3 className="mb-3 text-sm font-semibold">{side.label}</h3>
              <dl className="grid grid-cols-2 gap-3 text-sm">
                <dt className="text-muted-foreground">Trades</dt>
                <dd className="numeric text-right font-semibold">{side.trades}</dd>
                <dt className="text-muted-foreground">Win rate</dt>
                <dd className="numeric text-right font-semibold">
                  {side.winRate === null ? "—" : formatPercentDecimal(side.winRate)}
                </dd>
                <dt className="text-muted-foreground">Net PnL</dt>
                <dd className="min-w-0 text-right font-semibold">
                  <AnalyticsPnl value={side.pnl} currency={currency} />
                </dd>
              </dl>
            </section>
          ))}
        </div>
        <TradeCountBar
          label={`${direction.longTrades} long trades, ${direction.shortTrades} short trades`}
          segments={[
            { key: "long", count: direction.longTrades, color: "var(--primary)" },
            { key: "short", count: direction.shortTrades, color: "var(--muted-foreground)" },
          ]}
        />
      </CardContent>
    </Card>
  );
}
