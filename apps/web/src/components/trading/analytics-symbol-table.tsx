import type { TraderAnalyticsSymbolPerformance } from "@propfirm/contracts/trading";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@propfirm/ui/components/card";
import { formatPercentDecimal, formatVolumeForDisplay } from "../../lib/decimal-display";
import { AnalyticsPnl } from "./analytics-kpi-grid";

export function AnalyticsSymbolTable({
  symbols,
  currency,
}: {
  readonly symbols: readonly TraderAnalyticsSymbolPerformance[];
  readonly currency: string;
}) {
  return (
    <Card aria-label="Symbol performance" className="workspace-chart-card min-w-0">
      <CardHeader>
        <CardTitle asChild>
          <h2>Symbol Performance</h2>
        </CardTitle>
        <CardDescription>
          Closed positions by symbol. Volume includes closing fills only.
        </CardDescription>
      </CardHeader>
      <CardContent className="min-w-0">
        <div
          role="region"
          aria-label="Scrollable symbol performance"
          tabIndex={0}
          className="max-w-full overflow-x-auto rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <table aria-label="Symbol performance" className="w-full min-w-[680px] text-sm">
            <thead className="border-b border-border bg-background-secondary text-caption text-muted-foreground">
              <tr>
                <th
                  scope="col"
                  className="sticky left-0 bg-background-secondary p-3 text-left font-medium"
                >
                  Symbol
                </th>
                {["Trades", "Win Rate", "Net PnL", "Average Trade", "Volume"].map((label) => (
                  <th
                    key={label}
                    scope="col"
                    className="whitespace-nowrap p-3 text-right font-medium"
                  >
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {symbols.map((item) => (
                <tr key={item.symbol} className="transition-colors hover:bg-accent/40">
                  <th scope="row" className="sticky left-0 bg-card p-3 text-left font-semibold">
                    {item.symbol}
                  </th>
                  <td className="numeric p-3 text-right">{item.tradeCount}</td>
                  <td className="numeric whitespace-nowrap p-3 text-right">
                    {formatPercentDecimal(item.winRate)}
                  </td>
                  <td className="whitespace-nowrap p-3 text-right font-semibold">
                    <AnalyticsPnl value={item.netRealizedPnl} currency={currency} />
                  </td>
                  <td className="whitespace-nowrap p-3 text-right">
                    <AnalyticsPnl value={item.averageTradePnl} currency={currency} />
                  </td>
                  <td className="numeric whitespace-nowrap p-3 text-right">
                    {formatVolumeForDisplay(item.totalVolume)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}
