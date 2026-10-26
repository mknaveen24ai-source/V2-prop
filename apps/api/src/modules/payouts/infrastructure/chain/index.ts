import type { ApiConfig } from "@propfirm/config/server";
import type { PayoutChain } from "../../domain/payout-rail.js";
import { BitcoinChainAdapter } from "./bitcoin-chain-adapter.js";
import type { ChainAdapter, ChainHttpOptions } from "./chain-types.js";
import { EvmChainAdapter } from "./evm-chain-adapter.js";
import { TronChainAdapter } from "./tron-chain-adapter.js";

export * from "./addresses.js";
export * from "./chain-types.js";
export * from "./chain-verifier.js";
export { BitcoinChainAdapter } from "./bitcoin-chain-adapter.js";
export { EvmChainAdapter } from "./evm-chain-adapter.js";
export { TronChainAdapter, TRANSFER_EVENT_TOPIC } from "./tron-chain-adapter.js";

export type ChainAdapters = Readonly<Record<PayoutChain, ChainAdapter>>;

/** One adapter per payout chain from the API configuration; tests pass their own `fetch`. */
export function createChainAdapters(
  config: ApiConfig["payoutReconciliation"],
  fetchImplementation: typeof fetch = fetch,
): ChainAdapters {
  const http: ChainHttpOptions = {
    fetchImplementation,
    timeoutMilliseconds: config.requestTimeoutMilliseconds,
  };
  const { chains } = config;
  return Object.freeze({
    BTC: new BitcoinChainAdapter(chains.BTC, http),
    TRON: new TronChainAdapter(chains.TRON, http),
    ETHEREUM: new EvmChainAdapter("ETHEREUM", chains.ETHEREUM, http),
    BSC: new EvmChainAdapter("BSC", chains.BSC, http),
  });
}
