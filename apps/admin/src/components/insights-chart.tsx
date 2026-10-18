import { useId } from "react";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from "@propfirm/ui/components/card";
import { Empty, EmptyHeader, EmptyTitle, EmptyDescription } from "@propfirm/ui/components/empty";
import { ChartBoundary, ChartContainer, ChartTooltip } from "@propfirm/ui/components/chart";

const ZERO_DECIMAL = /^-?0(?:\.0+)?$/;
const chartConfig = { value: { label: "Value", color: "var(--primary)" } };
export interface EvidencePoint {
  label: string;
  exact: string;
  value: number | null;
}
// The only decimal -> Number conversion is the chart geometry boundary.
export function evidencePoint(label: string, exact: string | null): EvidencePoint | null {
  if (exact === null) return null;
  const value = Number(exact);
  const drawable = Number.isFinite(value) && (value !== 0 || ZERO_DECIMAL.test(exact));
  return { label, exact, value: drawable ? value : null };
}
function ExactTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: readonly { payload?: EvidencePoint }[];
}) {
  const item = payload?.[0]?.payload;
  return active && item ? (
    <div className="rounded-lg border border-border bg-popover p-3 text-sm shadow-md">
      <p className="text-muted-foreground">{item.label}</p>
      <p className="font-mono font-semibold tabular-nums">{item.exact}</p>
    </div>
  ) : null;
}
export function EvidenceChart({
  title,
  description,
  data,
  area = false,
  horizontal = false,
  className = "",
  unit,
}: {
  title: string;
  description: string;
  data: EvidencePoint[];
  area?: boolean;
  horizontal?: boolean;
  className?: string;
  unit?: string;
}) {
  const gradientId = `evidence-${useId().replaceAll(":", "")}`;
  return (
    <Card className={`min-w-0 overflow-hidden ${className}`}>
      <CardHeader className="gap-2">
        <div className="flex items-start justify-between gap-4">
          <CardTitle>{title}</CardTitle>
          {unit ? (
            <span className="shrink-0 rounded-full border border-border px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              {unit}
            </span>
          ) : null}
        </div>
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
            <ChartBoundary
              fallback={
                <p
                  role="status"
                  className="rounded-xl bg-background-secondary p-5 text-sm text-muted-foreground"
                >
                  Chart unavailable. Exact source values remain available below.
                </p>
              }
            >
              <ChartContainer
                config={chartConfig}
                className="h-64 w-full sm:h-72"
                aria-label={title}
              >
                {area ? (
                  <AreaChart
                    accessibilityLayer
                    data={data}
                    margin={{ left: 8, right: 12, top: 10, bottom: 0 }}
                  >
                    <defs>
                      <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="var(--color-value)" stopOpacity={0.3} />
                        <stop offset="100%" stopColor="var(--color-value)" stopOpacity={0.015} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid vertical={false} strokeDasharray="3 5" />
                    <XAxis dataKey="label" tickLine={false} axisLine={false} minTickGap={32} />
                    <YAxis
                      width={68}
                      tickLine={false}
                      axisLine={false}
                      allowDecimals={unit !== "Count"}
                    />
                    <ChartTooltip content={<ExactTooltip />} />
                    <Area
                      dataKey="value"
                      type="linear"
                      stroke="var(--color-value)"
                      fill={`url(#${gradientId})`}
                      strokeWidth={2.5}
                      dot={data.length === 1 ? { r: 4, fill: "var(--color-value)" } : false}
                      activeDot={{ r: 5, stroke: "var(--card)", strokeWidth: 3 }}
                      isAnimationActive={false}
                    />
                  </AreaChart>
                ) : (
                  <BarChart
                    accessibilityLayer
                    data={data}
                    layout={horizontal ? "vertical" : "horizontal"}
                    margin={{ left: 0, right: 12, top: 10, bottom: 0 }}
                    barSize={horizontal ? 16 : 32}
                  >
                    <CartesianGrid
                      vertical={horizontal}
                      horizontal={!horizontal}
                      strokeDasharray="3 5"
                    />
                    <XAxis
                      type={horizontal ? "number" : "category"}
                      dataKey={horizontal ? "value" : "label"}
                      tickLine={false}
                      axisLine={false}
                      minTickGap={16}
                      allowDecimals={unit !== "Count"}
                    />
                    <YAxis
                      type={horizontal ? "category" : "number"}
                      dataKey={horizontal ? "label" : "value"}
                      width={horizontal ? 132 : 68}
                      tickLine={false}
                      axisLine={false}
                      tick={{ fontSize: 11 }}
                      allowDecimals={unit !== "Count"}
                    />
                    <ChartTooltip content={<ExactTooltip />} />
                    <Bar
                      dataKey="value"
                      fill="var(--color-value)"
                      radius={horizontal ? [0, 6, 6, 0] : [6, 6, 0, 0]}
                      isAnimationActive={false}
                    />
                  </BarChart>
                )}
              </ChartContainer>
            </ChartBoundary>
            {data.some((row) => row.value === null) ? (
              <p className="mt-2 text-xs text-muted-foreground">
                Some values are outside the chart range. Use the exact source values below.
              </p>
            ) : null}
            {data.every((row) => ZERO_DECIMAL.test(row.exact)) ? (
              <p className="mt-2 text-xs text-muted-foreground">All returned values are zero.</p>
            ) : null}
            <details className="mt-4 border-t border-border pt-4">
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
