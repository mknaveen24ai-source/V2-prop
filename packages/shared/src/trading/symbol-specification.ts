export interface SymbolSpecification {
  readonly assetClass: "FOREX" | "METAL" | "INDEX";
  readonly contractSize: string;
  readonly notionalCurrency: string;
  readonly profitCurrency: string;
  readonly leverage: string;
}

const FOREX_SYMBOLS = new Set(
  "EURUSD GBPUSD USDJPY USDCHF AUDUSD USDCAD NZDUSD EURGBP EURJPY GBPJPY EURCHF EURCAD EURAUD GBPAUD GBPCAD GBPCHF AUDJPY AUDCAD CADJPY CHFJPY".split(
    " ",
  ),
);

const INDEX_QUOTE_CURRENCIES: Readonly<Record<string, string>> = Object.freeze({
  US30: "USD",
  US500: "USD",
  NAS100: "USD",
  GER40: "EUR",
  UK100: "GBP",
  JP225: "JPY",
  FRA40: "EUR",
  AUS200: "AUD",
});

export const USD_CONVERSIONS: Readonly<
  Record<string, Readonly<{ symbol: string; inverse: boolean }>>
> = Object.freeze({
  EUR: Object.freeze({ symbol: "EURUSD", inverse: false }),
  GBP: Object.freeze({ symbol: "GBPUSD", inverse: false }),
  AUD: Object.freeze({ symbol: "AUDUSD", inverse: false }),
  NZD: Object.freeze({ symbol: "NZDUSD", inverse: false }),
  JPY: Object.freeze({ symbol: "USDJPY", inverse: true }),
  CHF: Object.freeze({ symbol: "USDCHF", inverse: true }),
  CAD: Object.freeze({ symbol: "USDCAD", inverse: true }),
});

/** V2 platform contracts, independent of provider contract metadata. */
export function symbolSpecification(symbol: string): SymbolSpecification {
  if (FOREX_SYMBOLS.has(symbol)) {
    return Object.freeze({
      assetClass: "FOREX",
      contractSize: "100000",
      notionalCurrency: symbol.slice(0, 3),
      profitCurrency: symbol.slice(3, 6),
      leverage: "30",
    });
  }
  if (symbol === "XAUUSD" || symbol === "XAGUSD") {
    return Object.freeze({
      assetClass: "METAL",
      contractSize: symbol === "XAUUSD" ? "100" : "5000",
      notionalCurrency: "USD",
      profitCurrency: "USD",
      leverage: "10",
    });
  }
  const currency = INDEX_QUOTE_CURRENCIES[symbol];
  if (currency !== undefined) {
    return Object.freeze({
      assetClass: "INDEX",
      contractSize: "1",
      notionalCurrency: currency,
      profitCurrency: currency,
      leverage: "10",
    });
  }
  throw new Error(`No authoritative specification for ${symbol}`);
}

export function usdConversionForCurrency(
  currency: string,
): Readonly<{ symbol: string; inverse: boolean }> | null {
  if (currency === "USD") return null;
  const conversion = USD_CONVERSIONS[currency];
  if (conversion === undefined) throw new Error(`No authoritative USD conversion for ${currency}`);
  return conversion;
}

export function pnlDependencySymbols(symbol: string): readonly string[] {
  const specification = symbolSpecification(symbol);
  const conversion = usdConversionForCurrency(specification.profitCurrency);
  return Object.freeze(
    conversion === null || conversion.symbol === symbol
      ? [symbol]
      : [symbol, conversion.symbol].sort(),
  );
}
