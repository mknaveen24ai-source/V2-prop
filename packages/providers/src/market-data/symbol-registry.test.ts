import { describe, expect, it } from "vitest";
import {
  BIQUOTE_LAUNCH_SYMBOLS,
  createLaunchSymbolRegistry,
  SymbolRegistryError,
} from "./symbol-registry.js";

const EXACT_SYMBOLS = [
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
] as const;

describe("BiQuote launch symbol registry", () => {
  it("contains exactly the locked 20 Forex, 2 Metal and 8 Index symbols", () => {
    const registry = createLaunchSymbolRegistry();
    expect(registry.entries.map((entry) => entry.canonicalSymbol)).toEqual(EXACT_SYMBOLS);
    expect(registry.entries).toHaveLength(30);
    expect(registry.entries.filter((entry) => entry.assetClass === "FOREX")).toHaveLength(20);
    expect(registry.entries.filter((entry) => entry.assetClass === "METAL")).toHaveLength(2);
    expect(registry.entries.filter((entry) => entry.assetClass === "INDEX")).toHaveLength(8);
    expect(registry.entries.some((entry) => entry.canonicalSymbol.includes("BTC"))).toBe(false);
    expect(registry.getByCanonical("NAS100")?.providerSymbol).toBe("USTEC");
    expect(registry.getByCanonical("GER40")?.providerSymbol).toBe("DE30");
    expect(registry.getByCanonical("FRA40")?.providerSymbol).toBe("FR40");
  });

  it.each([
    ["duplicate canonical", [...BIQUOTE_LAUNCH_SYMBOLS.slice(0, -1), BIQUOTE_LAUNCH_SYMBOLS[0]]],
    [
      "ambiguous provider alias",
      BIQUOTE_LAUNCH_SYMBOLS.map((entry, index) =>
        index === 1
          ? { ...entry, providerSymbol: BIQUOTE_LAUNCH_SYMBOLS[0]?.providerSymbol }
          : entry,
      ),
    ],
    ["missing symbol", BIQUOTE_LAUNCH_SYMBOLS.slice(0, -1)],
    [
      "extra symbol",
      [
        ...BIQUOTE_LAUNCH_SYMBOLS.slice(0, -1),
        { ...BIQUOTE_LAUNCH_SYMBOLS[29], canonicalSymbol: "BTCUSD" },
      ],
    ],
    [
      "unknown asset class",
      BIQUOTE_LAUNCH_SYMBOLS.map((entry, index) =>
        index === 0 ? { ...entry, assetClass: "CRYPTO" } : entry,
      ),
    ],
    [
      "invalid provider alias",
      BIQUOTE_LAUNCH_SYMBOLS.map((entry, index) =>
        index === 0 ? { ...entry, providerSymbol: "EUR/USD" } : entry,
      ),
    ],
  ] as const)("rejects %s", (_label, entries) => {
    expect(() => createLaunchSymbolRegistry(entries)).toThrow(SymbolRegistryError);
  });
});
