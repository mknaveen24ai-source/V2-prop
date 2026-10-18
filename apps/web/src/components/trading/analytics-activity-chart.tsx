import * as React from "react";
import { CalendarDaysIcon } from "lucide-react";
import type { TraderAnalyticsDailyPoint } from "@propfirm/contracts/trading";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@propfirm/ui/components/card";
import { Tooltip, TooltipContent, TooltipTrigger } from "@propfirm/ui/components/tooltip";
import { formatCurrencyForDisplay } from "../../lib/decimal-display";

const DAY_MS = 86_400_000;
const WEEK_DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export function AnalyticsActivityChart({
  points,
  currency,
}: {
  readonly points: readonly TraderAnalyticsDailyPoint[];
  readonly currency: string;
}) {
  const calendar = React.useMemo(() => {
    const last = points.at(-1);
    if (last === undefined) return null;
    const lastDate = Date.parse(`${last.date}T00:00:00.000Z`);
    if (!Number.isFinite(lastDate)) return null;
    // Show twelve UTC weeks ending with the most recent supplied trading day.
    const lastMonday = lastDate - ((new Date(lastDate).getUTCDay() + 6) % 7) * DAY_MS;
    const start = lastMonday - 11 * 7 * DAY_MS;
    const byDate = new Map(points.map((point) => [point.date, point]));
    const maximum = points.reduce((count, point) => Math.max(count, point.tradeCount), 1);
    return {
      maximum,
      weeks: Array.from({ length: 12 }, (_, week) =>
        Array.from({ length: 7 }, (_, day) => {
          const time = start + (week * 7 + day) * DAY_MS;
          const date = new Date(time).toISOString().slice(0, 10);
          return { date, point: byDate.get(date), future: time > lastDate };
        }),
      ),
    };
  }, [points]);
  const summaryId = React.useId();

  return (
    <Card aria-label="Trading activity" className="workspace-chart-card min-w-0">
      <CardHeader>
        <div className="flex items-center gap-2">
          <CalendarDaysIcon aria-hidden="true" className="size-4 text-muted-foreground" />
          <CardTitle asChild>
            <h2>Trading activity</h2>
          </CardTitle>
        </div>
        <CardDescription>Closed trades by day · UTC</CardDescription>
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-5">
        {calendar === null ? (
          <p className="text-sm text-muted-foreground">No activity days available.</p>
        ) : (
          <figure aria-describedby={summaryId}>
            <div
              role="region"
              aria-label="Scrollable trading activity"
              tabIndex={0}
              className="overflow-x-auto rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <div className="grid min-w-[26rem] grid-cols-[auto_minmax(0,1fr)] gap-3">
                <div
                  aria-hidden="true"
                  className="grid grid-rows-7 items-center gap-1.5 text-[0.625rem] text-muted-foreground"
                >
                  {WEEK_DAYS.map((day, index) => (
                    <span key={day}>{index % 2 === 0 ? day : ""}</span>
                  ))}
                </div>
                <div className="grid min-w-0 grid-cols-12 gap-1.5">
                  {calendar.weeks.map((week) => (
                    <div key={week[0]!.date} className="grid grid-rows-7 gap-1.5">
                      {week.map(({ date, point, future }) => {
                        const label =
                          point === undefined
                            ? `${date}: no trading day reported`
                            : `${date}: ${point.tradeCount} closed ${point.tradeCount === 1 ? "trade" : "trades"}, net PnL ${formatCurrencyForDisplay(point.netRealizedPnl, currency)}`;
                        return point === undefined ? (
                          <span
                            key={date}
                            aria-hidden="true"
                            title={future ? undefined : label}
                            className={`aspect-square rounded-[4px] ${future ? "bg-transparent" : "bg-accent/60"}`}
                          />
                        ) : (
                          <Tooltip key={date}>
                            <TooltipTrigger asChild>
                              <button
                                type="button"
                                aria-label={label}
                                className="aspect-square min-h-6 min-w-6 rounded-[4px] outline-none ring-offset-2 ring-offset-card focus-visible:ring-2 focus-visible:ring-ring"
                                style={{
                                  backgroundColor: `color-mix(in srgb, var(--brand) ${30 + (point.tradeCount / calendar.maximum) * 70}%, var(--card))`,
                                }}
                              />
                            </TooltipTrigger>
                            <TooltipContent>
                              <p className="max-w-64">{label}</p>
                            </TooltipContent>
                          </Tooltip>
                        );
                      })}
                    </div>
                  ))}
                </div>
              </div>
            </div>
            <figcaption
              id={summaryId}
              className="mt-4 text-caption leading-relaxed text-muted-foreground"
            >
              Twelve weeks through {points.at(-1)!.date}. More color means more closed trades.
              Unfilled days have no reported trading activity in this selection.
            </figcaption>
          </figure>
        )}
        <div
          aria-hidden="true"
          className="flex items-center justify-end gap-1.5 text-caption text-muted-foreground"
        >
          <span className="mr-1">Less</span>
          {[0.3, 0.5, 0.75, 1].map((opacity) => (
            <span key={opacity} className="size-3 rounded-[3px] bg-brand" style={{ opacity }} />
          ))}
          <span className="ml-1">More</span>
        </div>
      </CardContent>
    </Card>
  );
}
