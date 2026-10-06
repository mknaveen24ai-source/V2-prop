import * as React from "react";
import {
  CandlestickSeries,
  createChart,
  type IChartApi,
  type ISeriesApi,
} from "lightweight-charts";
import type { TraderHistoricalBar } from "@propfirm/contracts/trading";
import { useTheme } from "@propfirm/ui/theme";
import { toChartCandle, toChartCandles } from "../../lib/chart-adapter";

export interface ChartPatch {
  readonly sequence: number;
  readonly bars: readonly TraderHistoricalBar[];
}

function chartColors(element: HTMLElement) {
  const css = getComputedStyle(element);
  return {
    background: css.getPropertyValue("--background").trim(),
    foreground: css.getPropertyValue("--foreground-secondary").trim(),
    border: css.getPropertyValue("--border").trim(),
    positive: css.getPropertyValue("--success").trim(),
    negative: css.getPropertyValue("--danger").trim(),
  };
}

export function MarketChart({
  bars,
  patch,
  digits,
  tickSize,
}: {
  readonly digits: number;
  readonly tickSize: string;
  readonly bars: readonly TraderHistoricalBar[];
  readonly patch: ChartPatch | null;
}) {
  const { theme } = useTheme();
  const containerRef = React.useRef<HTMLDivElement>(null);
  const chartRef = React.useRef<IChartApi | null>(null);
  const seriesRef = React.useRef<ISeriesApi<"Candlestick"> | null>(null);
  const appliedSequence = React.useRef(-1);

  React.useEffect(() => {
    const element = containerRef.current;
    if (element === null) return;
    const colors = chartColors(document.documentElement);
    const chart = createChart(element, {
      width: element.clientWidth,
      height: element.clientHeight,
      layout: {
        background: { color: colors.background },
        textColor: colors.foreground,
        attributionLogo: true,
      },
      grid: { vertLines: { color: colors.border }, horzLines: { color: colors.border } },
      rightPriceScale: { borderColor: colors.border },
      timeScale: { borderColor: colors.border, timeVisible: true },
      crosshair: { mode: 0 },
    });
    const series = chart.addSeries(CandlestickSeries, {
      upColor: colors.positive,
      downColor: colors.negative,
      borderUpColor: colors.positive,
      borderDownColor: colors.negative,
      wickUpColor: colors.positive,
      wickDownColor: colors.negative,
    });
    chartRef.current = chart;
    seriesRef.current = series;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry !== undefined && entry.contentRect.width > 0 && entry.contentRect.height > 0) {
        chart.resize(entry.contentRect.width, entry.contentRect.height);
      }
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      seriesRef.current = null;
      chartRef.current = null;
      chart.remove();
    };
  }, []);

  React.useEffect(() => {
    seriesRef.current?.applyOptions({
      priceFormat: {
        type: "price",
        precision: digits,
        // Numeric conversion is confined to Lightweight Charts rendering.
        minMove: Number(tickSize),
      },
    });
  }, [digits, tickSize]);

  React.useEffect(() => {
    const series = seriesRef.current;
    if (series === null) return;
    series.setData(toChartCandles(bars));
    if (bars.length > 0) chartRef.current?.timeScale().fitContent();
  }, [bars]);

  React.useEffect(() => {
    if (patch === null || patch.sequence === appliedSequence.current || seriesRef.current === null)
      return;
    for (const bar of patch.bars) seriesRef.current.update(toChartCandle(bar));
    appliedSequence.current = patch.sequence;
  }, [patch]);

  React.useEffect(() => {
    const chart = chartRef.current;
    const series = seriesRef.current;
    if (chart === null || series === null) return;
    const colors = chartColors(document.documentElement);
    chart.applyOptions({
      layout: {
        background: { color: colors.background },
        textColor: colors.foreground,
        attributionLogo: true,
      },
      grid: { vertLines: { color: colors.border }, horzLines: { color: colors.border } },
      rightPriceScale: { borderColor: colors.border },
      timeScale: { borderColor: colors.border },
    });
    series.applyOptions({
      upColor: colors.positive,
      downColor: colors.negative,
      borderUpColor: colors.positive,
      borderDownColor: colors.negative,
      wickUpColor: colors.positive,
      wickDownColor: colors.negative,
    });
  }, [theme]);

  return (
    <div
      ref={containerRef}
      className="terminal-market-chart min-w-0 overflow-hidden"
      aria-hidden="true"
    />
  );
}
