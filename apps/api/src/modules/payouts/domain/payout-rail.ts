/**
 * P-02 (D-05): the payout rail. Funds leave by a manual transfer from the firm wallet, as BTC on
 * Bitcoin mainnet or USDT on Tron (TRC20), Ethereum (ERC20) or BNB Smart Chain (BEP20). There is
 * no per-cycle cap. A payout names one of these asset/network pairs when it is requested, and
 * "mark paid" must carry a transaction reference of that network's shape.
 *
 * Pure rules only: addresses, chain data and database access live in infrastructure.
 */

export type PayoutChain = "BTC" | "TRON" | "ETHEREUM" | "BSC";
export type PayoutRailAsset = "BTC" | "USDT";

/** The only recognised payout rail (D-05: manual transfer from the firm wallet). */
export const MANUAL_FIRM_WALLET_RAIL = "MANUAL_FIRM_WALLET";

export interface PayoutRail {
  readonly asset: PayoutRailAsset;
  /** Canonical value stored on the payout and its transfer. */
  readonly network: "BITCOIN_MAINNET" | "TRON_TRC20" | "ETHEREUM_ERC20" | "BSC_BEP20";
  readonly chain: PayoutChain;
  /** Transaction reference shape for this network (matched case-insensitively). */
  readonly txReferencePattern: RegExp;
  /** Token contract (EVM: lower-case 0x…; Tron: base58) and its decimals; null for native BTC. */
  readonly token: Readonly<{ contract: string; decimals: number }> | null;
}

/**
 * USDT contracts. Sources checked while writing this (Phase 06): the Ethereum and Tron addresses
 * match Tether's published supported-protocols page (tether.to/en/supported-protocols); the BSC
 * address is the Binance-Peg "BSC-USD" contract (CoinGecko "Binance Bridged USDT (BNB Smart
 * Chain)"; Tether does not issue USDT on BSC). Decimals are 6 (Ethereum, Tron) and 18 (BSC); they
 * are the well-known values of these contracts but were not re-read on-chain here, so confirm
 * them once with `decimals()` before the first production payout. Amounts are compared after
 * exact integer scaling. Changing a contract here is a financial-control change.
 */
export const USDT_TOKENS = Object.freeze({
  ETHEREUM: Object.freeze({
    contract: "0xdac17f958d2ee523a2206206994597c13d831ec7",
    decimals: 6,
  }),
  BSC: Object.freeze({ contract: "0x55d398326f99059ff775485246999027b3197955", decimals: 18 }),
  TRON: Object.freeze({ contract: "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t", decimals: 6 }),
} as const);

const HEX_64 = /^[0-9a-f]{64}$/i;
const HEX_0X_64 = /^0x[0-9a-f]{64}$/i;

export const PAYOUT_RAILS: Readonly<Record<PayoutRail["network"], PayoutRail>> = Object.freeze({
  BITCOIN_MAINNET: Object.freeze({
    asset: "BTC",
    network: "BITCOIN_MAINNET",
    chain: "BTC",
    txReferencePattern: HEX_64,
    token: null,
  }),
  TRON_TRC20: Object.freeze({
    asset: "USDT",
    network: "TRON_TRC20",
    chain: "TRON",
    txReferencePattern: HEX_64,
    token: USDT_TOKENS.TRON,
  }),
  ETHEREUM_ERC20: Object.freeze({
    asset: "USDT",
    network: "ETHEREUM_ERC20",
    chain: "ETHEREUM",
    txReferencePattern: HEX_0X_64,
    token: USDT_TOKENS.ETHEREUM,
  }),
  BSC_BEP20: Object.freeze({
    asset: "USDT",
    network: "BSC_BEP20",
    chain: "BSC",
    txReferencePattern: HEX_0X_64,
    token: USDT_TOKENS.BSC,
  }),
});

const NETWORK_ALIASES: Readonly<Record<string, PayoutRail["network"]>> = Object.freeze({
  BTC: "BITCOIN_MAINNET",
  BITCOIN: "BITCOIN_MAINNET",
  BITCOIN_MAINNET: "BITCOIN_MAINNET",
  TRC20: "TRON_TRC20",
  TRON: "TRON_TRC20",
  TRON_TRC20: "TRON_TRC20",
  TRX: "TRON_TRC20",
  ERC20: "ETHEREUM_ERC20",
  ETH: "ETHEREUM_ERC20",
  ETHEREUM: "ETHEREUM_ERC20",
  ETHEREUM_ERC20: "ETHEREUM_ERC20",
  BEP20: "BSC_BEP20",
  BSC: "BSC_BEP20",
  BNB: "BSC_BEP20",
  BSC_BEP20: "BSC_BEP20",
});

/** The rail for an asset/network pair as typed, or null when D-05 does not allow the pair. */
export function resolvePayoutRail(asset: string, network: string): PayoutRail | null {
  const key = network
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, "_");
  const canonical = NETWORK_ALIASES[key];
  if (canonical === undefined) return null;
  const rail = PAYOUT_RAILS[canonical];
  return rail.asset === asset.trim().toUpperCase() ? rail : null;
}

export function assertPayoutRail(asset: string, network: string): PayoutRail {
  const rail = resolvePayoutRail(asset, network);
  if (rail === null) throw new Error("PAYOUT_NETWORK_UNSUPPORTED");
  return rail;
}

/** Lower-case canonical form of a transaction reference, or null when it has the wrong shape. */
export function normalizePayoutTxReference(rail: PayoutRail, reference: string): string | null {
  const trimmed = reference.trim();
  return rail.txReferencePattern.test(trimmed) ? trimmed.toLowerCase() : null;
}

export function assertPayoutTxReference(rail: PayoutRail, reference: string): string {
  const normalized = normalizePayoutTxReference(rail, reference);
  if (normalized === null) throw new Error("PAYOUT_TX_REFERENCE_INVALID");
  return normalized;
}

export function assertPayoutProvider(provider: string): string {
  if (provider.trim().toUpperCase() !== MANUAL_FIRM_WALLET_RAIL) {
    throw new Error("PAYOUT_RAIL_UNKNOWN");
  }
  return MANUAL_FIRM_WALLET_RAIL;
}
