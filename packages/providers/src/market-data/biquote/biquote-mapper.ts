import { decimalFromString, decimalToString } from "@propfirm/shared/decimal";
import type { Clock } from "@propfirm/shared/time";
import type { NormalizedTick } from "../normalized-tick.js";
import type { LaunchSymbolRegistry } from "../symbol-registry.js";
import { biquoteTickSchema } from "./biquote-schemas.js";

export type BiQuoteMappingErrorCode = "INVALID_PAYLOAD" | "UNKNOWN_PROVIDER_SYMBOL";

export class BiQuoteMappingError extends Error {
  override readonly name = "BiQuoteMappingError";

  constructor(readonly code: BiQuoteMappingErrorCode) {
    super(
      code === "INVALID_PAYLOAD" ? "BiQuote tick payload is invalid" : "BiQuote symbol is unknown",
    );
  }
}

export function mapBiQuoteTick(
  payload: unknown,
  registry: LaunchSymbolRegistry,
  clock: Clock,
  feedInstanceId: string,
): NormalizedTick {
  const parsed = biquoteTickSchema.safeParse(payload);
  if (!parsed.success) throw new BiQuoteMappingError("INVALID_PAYLOAD");
  const mapping = registry.getByProvider(parsed.data.symbol);
  if (mapping === undefined || !mapping.enabled) {
    throw new BiQuoteMappingError("UNKNOWN_PROVIDER_SYMBOL");
  }

  return Object.freeze({
    symbol: mapping.canonicalSymbol,
    bid: decimalToString(decimalFromString(String(parsed.data.bid))),
    ask: decimalToString(decimalFromString(String(parsed.data.ask))),
    providerTimestamp: new Date(parsed.data.timestamp).toISOString(),
    receivedTimestamp: clock.now().toISOString(),
    providerId: "biquote",
    feedInstanceId,
    rawSymbol: parsed.data.symbol,
  });
}
