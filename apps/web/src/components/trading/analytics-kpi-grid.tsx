import type { TraderAnalyticsSummary } from "@propfirm/contracts/trading";
import { Card, CardContent, CardHeader, CardTitle } from "@propfirm/ui/components/card";
import { cn } from "@propfirm/ui/lib/utils";
import {
  formatCurrencyForDisplay,
  formatDecimalForDisplay,
  formatPercentDecimal,
} from "../../lib/decimal-display";

export function analyticsPnlClassName(value: string | null): string {
  if (value === null || !/[1-9]/.test(value)) return "text-foreground";
  return value.startsWith("-")
    ? "text-danger"
    : "text-success [[data-theme=light]_&]:text-primary-hover";
}

export function AnalyticsPnl({
  value,
  currency,
}: {
  readonly value: string | null;
  readonly currency: string;
}) {
  return (
    <bdi className={cn("numeric overflow-wrap-anywhere", analyticsPnlClassName(value))}>
      {value === null ? "—" : formatCurrencyForDisplay(value, currency)}
    </bdi>
  );
}

export function AnalyticsKpiGrid({
  summary,
  currency,
}: {
  readonly summary: TraderAnalyticsSummary;
  readonly currency: string;
}) {
  const cards = [
    {
      label: "Net PnL",
      value: <AnalyticsPnl value={summary.netRealizedPnl} currency={currency} />,
      detail: "After trading costs",
    },
    {
      label: "Win Rate",
      value: summary.winRate === null ? "—" : formatPercentDecimal(summary.winRate),
      detail: "Of all closed trades",
    },
    {
      label: "Profit Factor",
      value: summary.profitFactor === null ? "—" : formatDecimalForDisplay(summary.profitFactor),
      detail: "Winning PnL / losing PnL",
    },
    { label: "Total Trades", value: summary.totalClosedTrades, detail: "Closed positions" },
    {
      label: "Average Trade PnL",
      value: <AnalyticsPnl value={summary.averageTradePnl} currency={currency} />,
      detail: "Per closed position",
    },
    {
      label: "Best Day",
      value: (
        <AnalyticsPnl value={summary.bestTradingDay?.netRealizedPnl ?? null} currency={currency} />
      ),
      detail: summary.bestTradingDay === null ? "—" : `${summary.bestTradingDay.date} · UTC`,
    },
  ];
  return (
    <section aria-label="Performance metrics" className="min-w-0">
      <div className="grid min-w-0 grid-cols-1 gap-3 min-[360px]:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6">
        {cards.map((card) => (
          <Card
            key={card.label}
            aria-label={card.label}
            className={`workspace-kpi min-w-0 gap-3 py-5 ${card.label === "Net PnL" ? "workspace-feature-card" : ""}`}
          >
            <CardHeader className="px-4">
              <CardTitle asChild>
                <h2>{card.label}</h2>
              </CardTitle>
            </CardHeader>
            <CardContent className="flex min-w-0 flex-col gap-2 px-4">
              <p className="numeric overflow-wrap-anywhere text-2xl font-semibold tracking-[-0.04em]">
                {card.value}
              </p>
              <p className="overflow-wrap-anywhere text-caption text-muted-foreground">
                {card.detail}
              </p>
            </CardContent>
          </Card>
        ))}
      </div>
    </section>
  );
}
