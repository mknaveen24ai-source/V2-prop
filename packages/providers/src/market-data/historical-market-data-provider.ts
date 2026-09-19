export const HISTORICAL_BAR_INTERVALS = ["1m", "5m", "15m", "30m", "1h", "4h", "1d"] as const;
export type HistoricalBarInterval = (typeof HISTORICAL_BAR_INTERVALS)[number];

export interface HistoricalBarsQuery {
  readonly symbol: string;
  readonly interval: HistoricalBarInterval;
  readonly limit: number;
}

export interface NormalizedHistoricalBar {
  readonly openTime: string;
  readonly open: string;
  readonly high: string;
  readonly low: string;
  readonly close: string;
  readonly isOpen: boolean;
}

export interface HistoricalBarsResult {
  readonly symbol: string;
  readonly interval: HistoricalBarInterval;
  readonly bars: readonly NormalizedHistoricalBar[];
}

export interface HistoricalMarketDataProvider {
  getBars(query: HistoricalBarsQuery): Promise<HistoricalBarsResult>;
}

export class HistoricalProviderError extends Error {
  override readonly name = "HistoricalProviderError";

  constructor(readonly code: "INVALID_PAYLOAD" | "UNAVAILABLE" | "TIMEOUT") {
    super(`Historical provider ${code.toLowerCase()}`);
  }
}
