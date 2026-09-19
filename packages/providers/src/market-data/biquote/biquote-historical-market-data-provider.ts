import { decimalFromString, decimalToString } from "@propfirm/shared/decimal";
import { z } from "zod";
import {
  HISTORICAL_BAR_INTERVALS,
  HistoricalProviderError,
  type HistoricalBarsQuery,
  type HistoricalBarsResult,
  type HistoricalMarketDataProvider,
  type NormalizedHistoricalBar,
} from "../historical-market-data-provider.js";
import { createBiQuoteSymbolMap, type BiQuoteSymbolMap } from "./biquote-symbol-map.js";
import { createLaunchSymbolRegistry, type LaunchSymbolRegistry } from "../symbol-registry.js";

const positivePrice = z.number().finite().positive();
const barSchema = z
  .object({
    openTime: z.string().datetime({ offset: true }),
    open: positivePrice,
    high: positivePrice,
    low: positivePrice,
    close: positivePrice,
    isOpen: z.boolean(),
    volume: z.number().finite().nonnegative().optional(),
    tickVolume: z.number().finite().nonnegative().optional(),
  })
  .strict();
const payloadSchema = z
  .object({
    symbol: z.string().min(1),
    interval: z.enum(HISTORICAL_BAR_INTERVALS),
    bars: z.array(barSchema),
  })
  .strict();

export interface BiQuoteHistoricalOptions {
  readonly baseUrl: string;
  readonly requestTimeoutMilliseconds: number;
  readonly registry?: LaunchSymbolRegistry;
  readonly symbolMap?: BiQuoteSymbolMap;
  readonly fetchImplementation?: typeof fetch;
}

function normalizedPrice(value: number): string {
  try {
    return decimalToString(decimalFromString(String(value)));
  } catch {
    throw new HistoricalProviderError("INVALID_PAYLOAD");
  }
}

function normalizePayload(
  payload: unknown,
  query: HistoricalBarsQuery,
  providerSymbol: string,
): HistoricalBarsResult {
  const parsed = payloadSchema.safeParse(payload);
  if (
    !parsed.success ||
    parsed.data.symbol !== providerSymbol ||
    parsed.data.interval !== query.interval
  ) {
    throw new HistoricalProviderError("INVALID_PAYLOAD");
  }
  const seen = new Set<string>();
  const bars: NormalizedHistoricalBar[] = parsed.data.bars.map((item) => {
    const timestamp = Date.parse(item.openTime);
    if (!Number.isFinite(timestamp)) throw new HistoricalProviderError("INVALID_PAYLOAD");
    const openTime = new Date(timestamp).toISOString();
    if (seen.has(openTime)) throw new HistoricalProviderError("INVALID_PAYLOAD");
    seen.add(openTime);
    const open = normalizedPrice(item.open);
    const high = normalizedPrice(item.high);
    const low = normalizedPrice(item.low);
    const close = normalizedPrice(item.close);
    const highDecimal = decimalFromString(high);
    const lowDecimal = decimalFromString(low);
    if (
      highDecimal.lt(open) ||
      highDecimal.lt(close) ||
      highDecimal.lt(lowDecimal) ||
      lowDecimal.gt(open) ||
      lowDecimal.gt(close) ||
      lowDecimal.gt(highDecimal)
    )
      throw new HistoricalProviderError("INVALID_PAYLOAD");
    return Object.freeze({ openTime, open, high, low, close, isOpen: item.isOpen });
  });
  bars.sort((left, right) => left.openTime.localeCompare(right.openTime));
  const openBars = bars.filter((bar) => bar.isOpen);
  if (openBars.length > 1 || (openBars.length === 1 && openBars[0] !== bars.at(-1))) {
    throw new HistoricalProviderError("INVALID_PAYLOAD");
  }
  return Object.freeze({
    symbol: query.symbol,
    interval: query.interval,
    bars: Object.freeze(bars),
  });
}

export class BiQuoteHistoricalMarketDataProvider implements HistoricalMarketDataProvider {
  private readonly symbolMap: BiQuoteSymbolMap;
  private readonly fetchImplementation: typeof fetch;

  constructor(private readonly options: BiQuoteHistoricalOptions) {
    this.symbolMap =
      options.symbolMap ?? createBiQuoteSymbolMap(options.registry ?? createLaunchSymbolRegistry());
    this.fetchImplementation = options.fetchImplementation ?? fetch;
  }

  async getBars(query: HistoricalBarsQuery): Promise<HistoricalBarsResult> {
    const providerSymbol = this.symbolMap.toProvider(query.symbol);
    if (
      providerSymbol === undefined ||
      !HISTORICAL_BAR_INTERVALS.includes(query.interval) ||
      !Number.isSafeInteger(query.limit) ||
      query.limit < 1 ||
      query.limit > 1000
    ) {
      throw new HistoricalProviderError("INVALID_PAYLOAD");
    }
    const url = new URL(
      `${this.options.baseUrl.replace(/\/$/, "")}/api/${encodeURIComponent(providerSymbol)}/ohlc`,
    );
    url.searchParams.set("interval", query.interval);
    url.searchParams.set("limit", String(query.limit));
    const controller = new AbortController();
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.options.requestTimeoutMilliseconds);
    try {
      const response = await this.fetchImplementation(url, { signal: controller.signal });
      if (!response.ok) throw new HistoricalProviderError("UNAVAILABLE");
      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new HistoricalProviderError("INVALID_PAYLOAD");
      }
      return normalizePayload(payload, query, providerSymbol);
    } catch (error: unknown) {
      if (timedOut) throw new HistoricalProviderError("TIMEOUT");
      if (error instanceof HistoricalProviderError) throw error;
      throw new HistoricalProviderError("UNAVAILABLE");
    } finally {
      clearTimeout(timeout);
    }
  }
}
