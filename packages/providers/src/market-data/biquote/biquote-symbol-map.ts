import { z } from "zod";
import type { LaunchSymbolRegistry } from "../symbol-registry.js";

export interface BiQuoteSymbolMapping {
  readonly canonicalSymbol: string;
  readonly providerSymbol: string;
}

export const BIQUOTE_SYMBOL_MAPPINGS = Object.freeze([
  { canonicalSymbol: "EURUSD", providerSymbol: "EURUSD" },
  { canonicalSymbol: "GBPUSD", providerSymbol: "GBPUSD" },
  { canonicalSymbol: "USDJPY", providerSymbol: "USDJPY" },
  { canonicalSymbol: "USDCHF", providerSymbol: "USDCHF" },
  { canonicalSymbol: "AUDUSD", providerSymbol: "AUDUSD" },
  { canonicalSymbol: "USDCAD", providerSymbol: "USDCAD" },
  { canonicalSymbol: "NZDUSD", providerSymbol: "NZDUSD" },
  { canonicalSymbol: "EURGBP", providerSymbol: "EURGBP" },
  { canonicalSymbol: "EURJPY", providerSymbol: "EURJPY" },
  { canonicalSymbol: "GBPJPY", providerSymbol: "GBPJPY" },
  { canonicalSymbol: "EURCHF", providerSymbol: "EURCHF" },
  { canonicalSymbol: "EURCAD", providerSymbol: "EURCAD" },
  { canonicalSymbol: "EURAUD", providerSymbol: "EURAUD" },
  { canonicalSymbol: "GBPAUD", providerSymbol: "GBPAUD" },
  { canonicalSymbol: "GBPCAD", providerSymbol: "GBPCAD" },
  { canonicalSymbol: "GBPCHF", providerSymbol: "GBPCHF" },
  { canonicalSymbol: "AUDJPY", providerSymbol: "AUDJPY" },
  { canonicalSymbol: "AUDCAD", providerSymbol: "AUDCAD" },
  { canonicalSymbol: "CADJPY", providerSymbol: "CADJPY" },
  { canonicalSymbol: "CHFJPY", providerSymbol: "CHFJPY" },
  { canonicalSymbol: "XAUUSD", providerSymbol: "XAUUSD" },
  { canonicalSymbol: "XAGUSD", providerSymbol: "XAGUSD" },
  { canonicalSymbol: "US30", providerSymbol: "US30" },
  { canonicalSymbol: "US500", providerSymbol: "US500" },
  { canonicalSymbol: "NAS100", providerSymbol: "USTEC" },
  { canonicalSymbol: "GER40", providerSymbol: "DE30" },
  { canonicalSymbol: "UK100", providerSymbol: "UK100" },
  { canonicalSymbol: "JP225", providerSymbol: "JP225" },
  { canonicalSymbol: "FRA40", providerSymbol: "FR40" },
  { canonicalSymbol: "AUS200", providerSymbol: "AUS200" },
] satisfies readonly BiQuoteSymbolMapping[]);

const mappingSchema = z.object({
  canonicalSymbol: z.string().regex(/^[A-Z0-9]+$/),
  providerSymbol: z.string().regex(/^[A-Z0-9_]+$/),
});

export interface BiQuoteSymbolMap {
  readonly mappings: readonly BiQuoteSymbolMapping[];
  toProvider(canonicalSymbol: string): string | undefined;
  toCanonical(providerSymbol: string): string | undefined;
}

export class BiQuoteSymbolMapError extends Error {
  override readonly name = "BiQuoteSymbolMapError";
}

export function createBiQuoteSymbolMap(
  registry: LaunchSymbolRegistry,
  input: unknown = BIQUOTE_SYMBOL_MAPPINGS,
): BiQuoteSymbolMap {
  const parsed = z.array(mappingSchema).safeParse(input);
  if (!parsed.success) throw new BiQuoteSymbolMapError("BiQuote symbol map is invalid");

  const mappings = parsed.data;
  const canonicalSymbols = mappings.map((mapping) => mapping.canonicalSymbol);
  const providerSymbols = mappings.map((mapping) => mapping.providerSymbol);
  const registrySymbols = registry.entries.map((entry) => entry.canonicalSymbol);
  if (mappings.length !== registrySymbols.length) {
    throw new BiQuoteSymbolMapError("BiQuote symbol map must cover the canonical launch registry");
  }
  if (new Set(canonicalSymbols).size !== canonicalSymbols.length) {
    throw new BiQuoteSymbolMapError("BiQuote canonical symbols must be unique");
  }
  if (new Set(providerSymbols).size !== providerSymbols.length) {
    throw new BiQuoteSymbolMapError("BiQuote provider symbols must be unambiguous");
  }
  if (
    canonicalSymbols.some((symbol) => registry.getByCanonical(symbol) === undefined) ||
    registrySymbols.some((symbol) => !canonicalSymbols.includes(symbol))
  ) {
    throw new BiQuoteSymbolMapError(
      "BiQuote symbol map does not match the canonical launch registry",
    );
  }

  const frozenMappings = Object.freeze(mappings.map((mapping) => Object.freeze({ ...mapping })));
  const byCanonical = new Map(
    frozenMappings.map((mapping) => [mapping.canonicalSymbol, mapping.providerSymbol]),
  );
  const byProvider = new Map(
    frozenMappings.map((mapping) => [mapping.providerSymbol, mapping.canonicalSymbol]),
  );
  return Object.freeze({
    mappings: frozenMappings,
    toProvider: (symbol: string) => byCanonical.get(symbol),
    toCanonical: (symbol: string) => byProvider.get(symbol),
  });
}
