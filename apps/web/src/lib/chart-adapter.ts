import type { TraderAnalyticsDailyPoint, TraderHistoricalBar } from "@propfirm/contracts/trading";
import type { CandlestickData, UTCTimestamp } from "lightweight-charts";

const CANONICAL_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const DECIMAL = /^(?:0|[1-9]\d*)(?:\.\d+)?$/;

export function toChartCandle(bar: TraderHistoricalBar): CandlestickData<UTCTimestamp> {
  if (!CANONICAL_ISO.test(bar.openTime) || new Date(bar.openTime).toISOString() !== bar.openTime) {
    throw new TypeError("Invalid candle time");
  }
  const price = (value: string): number => {
    if (!DECIMAL.test(value)) throw new TypeError("Invalid candle price");
    const visual = Number(value);
    if (!Number.isFinite(visual) || visual <= 0) throw new TypeError("Invalid candle price");
    return visual;
  };
  return {
    time: (Date.parse(bar.openTime) / 1000) as UTCTimestamp,
    open: price(bar.open),
    high: price(bar.high),
    low: price(bar.low),
    close: price(bar.close),
  };
}

export function toChartCandles(
  bars: readonly TraderHistoricalBar[],
): CandlestickData<UTCTimestamp>[] {
  let previous = "";
  return bars.map((bar) => {
    if (previous !== "" && bar.openTime <= previous) throw new TypeError("Candles must ascend");
    previous = bar.openTime;
    return toChartCandle(bar);
  });
}

export interface AnalyticsChartPoint {
  readonly time: string;
  readonly value: number;
  readonly color: string;
}

/** Lossy graph coordinates only. Never use these numbers for financial text or calculations. */
export function toAnalyticsChartPoints(
  points: readonly TraderAnalyticsDailyPoint[],
  colors: Readonly<{ positive: string; negative: string; neutral: string }>,
): AnalyticsChartPoint[] {
  let previous = "";
  return points.map((point) => {
    const time = `${point.date}T00:00:00.000Z`;
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(point.date) ||
      !Number.isFinite(Date.parse(time)) ||
      new Date(time).toISOString().slice(0, 10) !== point.date ||
      (previous !== "" && point.date <= previous)
    )
      throw new TypeError("Invalid analytics chart date");
    previous = point.date;
    if (
      typeof point.netRealizedPnl !== "string" ||
      !/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(point.netRealizedPnl)
    )
      throw new TypeError("Invalid analytics chart decimal");
    const visual = Number(point.netRealizedPnl);
    if (!Number.isFinite(visual)) throw new TypeError("Invalid analytics chart decimal");
    // Sign comes from the exact decimal string, including negative zero and tiny fractions.
    const color = !/[1-9]/.test(point.netRealizedPnl)
      ? colors.neutral
      : point.netRealizedPnl.startsWith("-")
        ? colors.negative
        : colors.positive;
    return { time: point.date, value: visual, color };
  });
}
