import type { NormalizedTick } from "@propfirm/providers";
import { decimalFromString, decimalToString } from "@propfirm/shared/decimal";

export type QuoteQualityFlag = "ABNORMAL_SPREAD" | "ABNORMAL_JUMP";
export type TickRejectionReason =
  | "UNKNOWN_SYMBOL"
  | "INVALID_PRICE"
  | "NON_POSITIVE_PRICE"
  | "INVERTED_SPREAD"
  | "INVALID_TIMESTAMP"
  | "FUTURE_TIMESTAMP"
  | "STALE"
  | "DUPLICATE"
  | "OUT_OF_ORDER";

export interface AcceptedQuote extends NormalizedTick {
  readonly normalizedSequence: bigint;
  readonly qualityFlags: readonly QuoteQualityFlag[];
}

export type QuoteAcceptanceResult =
  | Readonly<{ accepted: true; quote: AcceptedQuote }>
  | Readonly<{ accepted: false; reason: TickRejectionReason }>;

export interface QuoteStorePolicy {
  readonly canonicalSymbols: readonly string[];
  readonly staleAfterMillisecondsBySymbol: Readonly<Record<string, number>>;
  readonly futureToleranceMilliseconds: number;
  readonly maximumSpreadBasisPoints: string;
  readonly maximumJumpBasisPoints: string;
}

function parseTimestamp(value: string): number | null {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : null;
}

export class QuoteStore {
  readonly #canonicalSymbols: ReadonlySet<string>;
  readonly #staleAfterMillisecondsBySymbol: ReadonlyMap<string, number>;
  readonly #quotes = new Map<string, AcceptedQuote>();
  readonly #maximumSpreadBasisPoints;
  readonly #maximumJumpBasisPoints;

  constructor(private readonly policy: QuoteStorePolicy) {
    this.#canonicalSymbols = new Set(policy.canonicalSymbols);
    this.#staleAfterMillisecondsBySymbol = new Map(
      policy.canonicalSymbols.map((symbol) => {
        const staleAfterMilliseconds = policy.staleAfterMillisecondsBySymbol[symbol];
        if (
          staleAfterMilliseconds === undefined ||
          !Number.isInteger(staleAfterMilliseconds) ||
          staleAfterMilliseconds <= 0
        ) {
          throw new Error(`Missing positive staleness threshold for ${symbol}`);
        }
        return [symbol, staleAfterMilliseconds] as const;
      }),
    );
    this.#maximumSpreadBasisPoints = decimalFromString(policy.maximumSpreadBasisPoints);
    this.#maximumJumpBasisPoints = decimalFromString(policy.maximumJumpBasisPoints);
  }

  get(symbol: string): AcceptedQuote | undefined {
    return this.#quotes.get(symbol);
  }

  get size(): number {
    return this.#quotes.size;
  }

  staleAfterMillisecondsFor(symbol: string): number {
    const staleAfterMilliseconds = this.#staleAfterMillisecondsBySymbol.get(symbol);
    if (staleAfterMilliseconds === undefined) {
      throw new Error(`Unknown market-data symbol: ${symbol}`);
    }
    return staleAfterMilliseconds;
  }

  isFresh(symbol: string, now: Date, feedInstanceId: string): boolean {
    const quote = this.#quotes.get(symbol);
    if (quote === undefined || quote.feedInstanceId !== feedInstanceId) return false;
    const received = parseTimestamp(quote.receivedTimestamp);
    return (
      received !== null &&
      now.getTime() >= received - this.policy.futureToleranceMilliseconds &&
      now.getTime() - received <= this.staleAfterMillisecondsFor(symbol)
    );
  }

  accept(tick: NormalizedTick, now: Date): QuoteAcceptanceResult {
    if (!this.#canonicalSymbols.has(tick.symbol))
      return { accepted: false, reason: "UNKNOWN_SYMBOL" };

    let bid;
    let ask;
    try {
      bid = decimalFromString(tick.bid);
      ask = decimalFromString(tick.ask);
    } catch {
      return { accepted: false, reason: "INVALID_PRICE" };
    }
    if (!bid.greaterThan(0) || !ask.greaterThan(0)) {
      return { accepted: false, reason: "NON_POSITIVE_PRICE" };
    }
    if (ask.lessThan(bid)) return { accepted: false, reason: "INVERTED_SPREAD" };

    const receivedTime = parseTimestamp(tick.receivedTimestamp);
    const providerTime =
      tick.providerTimestamp === null ? null : parseTimestamp(tick.providerTimestamp);
    if (receivedTime === null || (tick.providerTimestamp !== null && providerTime === null)) {
      return { accepted: false, reason: "INVALID_TIMESTAMP" };
    }
    if (
      receivedTime > now.getTime() + this.policy.futureToleranceMilliseconds ||
      (providerTime !== null &&
        providerTime > receivedTime + this.policy.futureToleranceMilliseconds)
    ) {
      return { accepted: false, reason: "FUTURE_TIMESTAMP" };
    }
    if (
      now.getTime() - receivedTime > this.staleAfterMillisecondsFor(tick.symbol) ||
      (providerTime !== null &&
        receivedTime - providerTime > this.staleAfterMillisecondsFor(tick.symbol))
    ) {
      return { accepted: false, reason: "STALE" };
    }

    const current = this.#quotes.get(tick.symbol);
    const sameFeed =
      current !== undefined &&
      current.providerId === tick.providerId &&
      current.feedInstanceId === tick.feedInstanceId;
    if (sameFeed) {
      const currentOrderingTime = parseTimestamp(
        current.providerTimestamp ?? current.receivedTimestamp,
      );
      const incomingOrderingTime = providerTime ?? receivedTime;
      if (currentOrderingTime !== null && incomingOrderingTime < currentOrderingTime) {
        return { accepted: false, reason: "OUT_OF_ORDER" };
      }
      if (
        currentOrderingTime === incomingOrderingTime &&
        decimalFromString(current.bid).equals(bid) &&
        decimalFromString(current.ask).equals(ask)
      ) {
        return { accepted: false, reason: "DUPLICATE" };
      }
    }

    const qualityFlags: QuoteQualityFlag[] = [];
    const spreadBasisPoints = ask.minus(bid).dividedBy(bid).times(10_000);
    if (spreadBasisPoints.greaterThan(this.#maximumSpreadBasisPoints)) {
      qualityFlags.push("ABNORMAL_SPREAD");
    }
    if (current !== undefined) {
      const currentMid = decimalFromString(current.bid)
        .plus(decimalFromString(current.ask))
        .dividedBy(2);
      const incomingMid = bid.plus(ask).dividedBy(2);
      const jumpBasisPoints = incomingMid
        .minus(currentMid)
        .abs()
        .dividedBy(currentMid)
        .times(10_000);
      if (jumpBasisPoints.greaterThan(this.#maximumJumpBasisPoints)) {
        qualityFlags.push("ABNORMAL_JUMP");
      }
    }

    const normalizedSequence = sameFeed ? current.normalizedSequence + 1n : 1n;
    const quote = Object.freeze({
      ...tick,
      bid: decimalToString(bid),
      ask: decimalToString(ask),
      normalizedSequence,
      qualityFlags: Object.freeze(qualityFlags),
    });
    this.#quotes.set(tick.symbol, quote);
    return { accepted: true, quote };
  }
}
