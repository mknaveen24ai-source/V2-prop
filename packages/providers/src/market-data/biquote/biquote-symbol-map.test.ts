import { describe, expect, it } from "vitest";
import { createLaunchSymbolRegistry } from "../symbol-registry.js";
import {
  BIQUOTE_SYMBOL_MAPPINGS,
  BiQuoteSymbolMapError,
  createBiQuoteSymbolMap,
} from "./biquote-symbol-map.js";

describe("BiQuote symbol map", () => {
  it("provides an unambiguous two-way mapping for all 30 canonical symbols", () => {
    const registry = createLaunchSymbolRegistry();
    const symbolMap = createBiQuoteSymbolMap(registry);
    const aliases: Readonly<Record<string, string>> = {
      NAS100: "USTEC",
      GER40: "DE30",
      FRA40: "FR40",
    };

    expect(symbolMap.mappings).toHaveLength(30);
    expect(new Set(symbolMap.mappings.map((mapping) => mapping.canonicalSymbol)).size).toBe(30);
    expect(new Set(symbolMap.mappings.map((mapping) => mapping.providerSymbol)).size).toBe(30);
    expect(symbolMap.mappings).toEqual(
      registry.entries.map(({ canonicalSymbol }) => ({
        canonicalSymbol,
        providerSymbol: aliases[canonicalSymbol] ?? canonicalSymbol,
      })),
    );
    for (const mapping of symbolMap.mappings) {
      expect(symbolMap.toProvider(mapping.canonicalSymbol)).toBe(mapping.providerSymbol);
      expect(symbolMap.toCanonical(mapping.providerSymbol)).toBe(mapping.canonicalSymbol);
    }
    expect(symbolMap.toProvider("NAS100")).toBe("USTEC");
    expect(symbolMap.toProvider("GER40")).toBe("DE30");
    expect(symbolMap.toProvider("FRA40")).toBe("FR40");
    expect(symbolMap.toCanonical("USTEC")).toBe("NAS100");
    expect(symbolMap.toCanonical("DE30")).toBe("GER40");
    expect(symbolMap.toCanonical("FR40")).toBe("FRA40");
  });

  it.each([
    ["missing mapping", BIQUOTE_SYMBOL_MAPPINGS.slice(0, -1)],
    [
      "duplicate canonical symbol",
      [...BIQUOTE_SYMBOL_MAPPINGS.slice(0, -1), BIQUOTE_SYMBOL_MAPPINGS[0]],
    ],
    [
      "ambiguous provider symbol",
      BIQUOTE_SYMBOL_MAPPINGS.map((mapping, index) =>
        index === 1
          ? { ...mapping, providerSymbol: BIQUOTE_SYMBOL_MAPPINGS[0]?.providerSymbol }
          : mapping,
      ),
    ],
    [
      "unsupported canonical symbol",
      BIQUOTE_SYMBOL_MAPPINGS.map((mapping, index) =>
        index === 0 ? { ...mapping, canonicalSymbol: "BTCUSD" } : mapping,
      ),
    ],
  ] as const)("rejects %s", (_label, mappings) => {
    expect(() => createBiQuoteSymbolMap(createLaunchSymbolRegistry(), mappings)).toThrow(
      BiQuoteSymbolMapError,
    );
  });
});
