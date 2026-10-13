import { decimalFromString, decimalToString } from "@propfirm/shared/decimal";
import type { Clock } from "@propfirm/shared/time";
import type { NormalizedTick } from "../normalized-tick.js";
import type { LaunchSymbolRegistry } from "../symbol-registry.js";
import { biquoteTickSchema } from "./biquote-schemas.js";
import type { BiQuoteSymbolMap } from "./biquote-symbol-map.js";

export type BiQuoteMappingErrorCode =
  "INVALID_PAYLOAD" | "UNKNOWN_PROVIDER_SYMBOL" | "UNKNOWN_CANONICAL_SYMBOL";

export class BiQuoteMappingError extends Error {
  override readonly name = "BiQuoteMappingError";

  constructor(readonly code: BiQuoteMappingErrorCode) {
    super(
      code === "INVALID_PAYLOAD"
        ? "BiQuote tick payload is invalid"
        : code === "UNKNOWN_PROVIDER_SYMBOL"
          ? "BiQuote provider symbol is unknown"
          : "BiQuote canonical symbol is unknown",
    );
  }
}

export function mapBiQuoteTick(
  payload: unknown,
  registry: LaunchSymbolRegistry,
  symbolMap: BiQuoteSymbolMap,
  clock: Clock,
  feedInstanceId: string,
): NormalizedTick {
  const parsed = biquoteTickSchema.safeParse(payload);
  if (!parsed.success) throw new BiQuoteMappingError("INVALID_PAYLOAD");
  const canonicalSymbol = symbolMap.toCanonical(parsed.data.symbol);
  const entry =
    canonicalSymbol === undefined ? undefined : registry.getByCanonical(canonicalSymbol);
  if (entry === undefined || !entry.enabled) {
    throw new BiQuoteMappingError("UNKNOWN_PROVIDER_SYMBOL");
  }

  return Object.freeze({
    symbol: entry.canonicalSymbol,
    bid: decimalToString(decimalFromString(String(parsed.data.bid))),
    ask: decimalToString(decimalFromString(String(parsed.data.ask))),
    providerTimestamp: new Date(parsed.data.timestamp).toISOString(),
    receivedTimestamp: clock.now().toISOString(),
    providerId: "biquote",
    feedInstanceId,
    rawSymbol: parsed.data.symbol,
    ...(parsed.data.marketState
      ? { marketState: parsed.data.marketState.toUpperCase() as "OPEN" | "CLOSED" | "SUSPENDED" }
      : {}),
  });
}
