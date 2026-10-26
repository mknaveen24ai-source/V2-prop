import type { PayoutChain } from "../../domain/payout-rail.js";

/**
 * P-02 (D-45): what a public chain data source says about one transaction, reduced to the facts
 * the reconciliation compares. Addresses are normalised per chain (see addresses.ts) and amounts
 * stay exact integers in the asset's smallest unit until the verifier scales them.
 */
export interface ObservedTransfer {
  /** Normalised token contract; null for the native asset (BTC outputs). */
  readonly tokenContract: string | null;
  /** Normalised sender when the chain reports one per transfer (token Transfer events). */
  readonly sender: string | null;
  readonly recipient: string;
  /** Integer amount in the smallest unit (satoshi, or the token's base unit). */
  readonly amountUnits: bigint;
}

export type ChainLookup =
  | Readonly<{ found: false }>
  | Readonly<{
      found: true;
      /** The chain executed the transaction successfully (always true for found BTC). */
      succeeded: boolean;
      /** 0 while unconfirmed. */
      confirmations: number;
      blockHeight: number | null;
      /** When the containing block was produced; null while unconfirmed (review M-2). */
      blockTime: Date | null;
      transfers: readonly ObservedTransfer[];
      /** Addresses that funded the transaction (BTC inputs); empty where `sender` is per transfer. */
      inputAddresses: readonly string[];
    }>;

export interface ChainAdapter {
  readonly chain: PayoutChain;
  /** Host of the data source, for evidence and logs (never a key or a full URL). */
  readonly source: string;
  /** Resolves with `found: false` when the source answers "no such transaction". */
  lookup(txReference: string): Promise<ChainLookup>;
}

/** The data source could not give an answer (timeout, HTTP error, malformed body). Never a verdict. */
export class ChainSourceError extends Error {
  override readonly name = "ChainSourceError";
  readonly code = "CHAIN_SOURCE_UNAVAILABLE";

  constructor(
    readonly kind: "TIMEOUT" | "NETWORK" | "HTTP_STATUS" | "MALFORMED" | "RPC_ERROR",
    detail: string,
  ) {
    super(`${kind}: ${detail}`);
  }
}

export interface ChainEndpoint {
  readonly baseUrl: string;
  readonly apiKey: string | null;
}

export interface ChainHttpOptions {
  readonly fetchImplementation: typeof fetch;
  readonly timeoutMilliseconds: number;
}
