export interface SymbolSpecification {
  readonly assetClass: "FOREX" | "METAL" | "INDEX";
  readonly contractSize: string;
  readonly notionalCurrency: string;
  readonly leverage: string;
}

const fxSymbols = new Set(
  "EURUSD GBPUSD USDJPY USDCHF AUDUSD USDCAD NZDUSD EURGBP EURJPY GBPJPY EURCHF EURCAD EURAUD GBPAUD GBPCAD GBPCHF AUDJPY AUDCAD CADJPY CHFJPY".split(
    " ",
  ),
);
const indices: Readonly<Record<string, string>> = Object.freeze({
  US30: "USD",
  US500: "USD",
  NAS100: "USD",
  GER40: "EUR",
  FRA40: "EUR",
  UK100: "GBP",
  JP225: "JPY",
  AUS200: "AUD",
});

/** V2 platform contracts, independent of provider contract metadata. */
export function symbolSpecification(symbol: string): SymbolSpecification {
  if (fxSymbols.has(symbol))
    return Object.freeze({
      assetClass: "FOREX",
      contractSize: "100000",
      notionalCurrency: symbol.slice(0, 3),
      leverage: "30",
    });
  if (symbol === "XAUUSD" || symbol === "XAGUSD")
    return Object.freeze({
      assetClass: "METAL",
      contractSize: symbol === "XAUUSD" ? "100" : "5000",
      notionalCurrency: "USD",
      leverage: "10",
    });
  const currency = indices[symbol];
  if (currency !== undefined)
    return Object.freeze({
      assetClass: "INDEX",
      contractSize: "1",
      notionalCurrency: currency,
      leverage: "10",
    });
  throw new Error(`No authoritative specification for ${symbol}`);
}

export const USD_CONVERSIONS: Readonly<
  Record<string, Readonly<{ symbol: string; inverse: boolean }>>
> = Object.freeze({
  EUR: { symbol: "EURUSD", inverse: false },
  GBP: { symbol: "GBPUSD", inverse: false },
  AUD: { symbol: "AUDUSD", inverse: false },
  NZD: { symbol: "NZDUSD", inverse: false },
  JPY: { symbol: "USDJPY", inverse: true },
  CHF: { symbol: "USDCHF", inverse: true },
  CAD: { symbol: "USDCAD", inverse: true },
});
