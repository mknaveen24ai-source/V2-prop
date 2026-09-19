import type { TraderHistoricalBar } from "@propfirm/contracts/trading";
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
