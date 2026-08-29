import type { PriceTickPayload } from "@propfirm/contracts";

export interface RawMarketTick {
  readonly s: string;
  readonly b: number;
  readonly a: number;
  readonly t: number;
}

export class TickNormalizer {
  public normalize(raw: RawMarketTick): PriceTickPayload {
    return {
      symbol: raw.s.toUpperCase().trim(),
      bid: raw.b,
      ask: raw.a,
      timestamp: raw.t,
    };
  }
}
