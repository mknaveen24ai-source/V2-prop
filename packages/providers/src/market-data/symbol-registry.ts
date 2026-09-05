import { z } from "zod";

export const LAUNCH_ASSET_CLASSES = ["FOREX", "METAL", "INDEX"] as const;
export type LaunchAssetClass = (typeof LAUNCH_ASSET_CLASSES)[number];

export interface LaunchSymbolEntry {
  readonly canonicalSymbol: string;
  readonly assetClass: LaunchAssetClass;
  readonly enabled: boolean;
}

export const EXPECTED_CANONICAL_SYMBOLS = Object.freeze([
  "EURUSD",
  "GBPUSD",
  "USDJPY",
  "USDCHF",
  "AUDUSD",
  "USDCAD",
  "NZDUSD",
  "EURGBP",
  "EURJPY",
  "GBPJPY",
  "EURCHF",
  "EURCAD",
  "EURAUD",
  "GBPAUD",
  "GBPCAD",
  "GBPCHF",
  "AUDJPY",
  "AUDCAD",
  "CADJPY",
  "CHFJPY",
  "XAUUSD",
  "XAGUSD",
  "US30",
  "US500",
  "NAS100",
  "GER40",
  "UK100",
  "JP225",
  "FRA40",
  "AUS200",
] as const);

const entrySchema = z.object({
  canonicalSymbol: z.string().regex(/^[A-Z0-9]+$/),
  assetClass: z.enum(LAUNCH_ASSET_CLASSES),
  enabled: z.boolean(),
});

export const CANONICAL_LAUNCH_SYMBOLS = Object.freeze([
  ...EXPECTED_CANONICAL_SYMBOLS.slice(0, 20).map((symbol) => ({
    canonicalSymbol: symbol,
    assetClass: "FOREX" as const,
    enabled: true,
  })),
  ...EXPECTED_CANONICAL_SYMBOLS.slice(20, 22).map((symbol) => ({
    canonicalSymbol: symbol,
    assetClass: "METAL" as const,
    enabled: true,
  })),
  { canonicalSymbol: "US30", assetClass: "INDEX", enabled: true },
  { canonicalSymbol: "US500", assetClass: "INDEX", enabled: true },
  { canonicalSymbol: "NAS100", assetClass: "INDEX", enabled: true },
  { canonicalSymbol: "GER40", assetClass: "INDEX", enabled: true },
  { canonicalSymbol: "UK100", assetClass: "INDEX", enabled: true },
  { canonicalSymbol: "JP225", assetClass: "INDEX", enabled: true },
  { canonicalSymbol: "FRA40", assetClass: "INDEX", enabled: true },
  { canonicalSymbol: "AUS200", assetClass: "INDEX", enabled: true },
] satisfies readonly LaunchSymbolEntry[]);

export interface LaunchSymbolRegistry {
  readonly entries: readonly LaunchSymbolEntry[];
  getByCanonical(canonicalSymbol: string): LaunchSymbolEntry | undefined;
}

export class SymbolRegistryError extends Error {
  override readonly name = "SymbolRegistryError";
}

export function createLaunchSymbolRegistry(
  input: unknown = CANONICAL_LAUNCH_SYMBOLS,
): LaunchSymbolRegistry {
  const parsed = z.array(entrySchema).safeParse(input);
  if (!parsed.success) throw new SymbolRegistryError("Launch symbol registry is invalid");

  const entries = parsed.data;
  const canonicalSymbols = entries.map((entry) => entry.canonicalSymbol);
  const expected = new Set<string>(EXPECTED_CANONICAL_SYMBOLS);
  if (entries.length !== EXPECTED_CANONICAL_SYMBOLS.length) {
    throw new SymbolRegistryError("Launch symbol registry must contain exactly 30 entries");
  }
  if (new Set(canonicalSymbols).size !== canonicalSymbols.length) {
    throw new SymbolRegistryError("Launch canonical symbols must be unique");
  }
  if (canonicalSymbols.some((symbol) => !expected.has(symbol))) {
    throw new SymbolRegistryError("Launch symbol registry contains an unsupported symbol");
  }
  if (EXPECTED_CANONICAL_SYMBOLS.some((symbol) => !canonicalSymbols.includes(symbol))) {
    throw new SymbolRegistryError("Launch symbol registry is missing a canonical symbol");
  }
  const expectedCounts: Readonly<Record<LaunchAssetClass, number>> = {
    FOREX: 20,
    METAL: 2,
    INDEX: 8,
  };
  for (const assetClass of LAUNCH_ASSET_CLASSES) {
    if (
      entries.filter((entry) => entry.assetClass === assetClass).length !==
      expectedCounts[assetClass]
    ) {
      throw new SymbolRegistryError(`Launch ${assetClass} symbol count is invalid`);
    }
  }

  const frozenEntries = Object.freeze(entries.map((entry) => Object.freeze({ ...entry })));
  const byCanonical = new Map(frozenEntries.map((entry) => [entry.canonicalSymbol, entry]));
  return Object.freeze({
    entries: frozenEntries,
    getByCanonical: (symbol: string) => byCanonical.get(symbol),
  });
}
