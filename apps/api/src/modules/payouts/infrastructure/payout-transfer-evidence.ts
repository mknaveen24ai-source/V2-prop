import { createHash } from "node:crypto";
import { loadApiConfig, type ApiConfig } from "@propfirm/config/server";
import type { ErrorCode } from "@propfirm/contracts/errors";
import type { DatabaseTransaction } from "@propfirm/database";
import { decimalFromString } from "@propfirm/shared/decimal";
import { moneyFromString, RollingQuoteError } from "@propfirm/shared/pricing";
import {
  assertPayoutProvider,
  assertPayoutRail,
  assertPayoutTxReference,
  isValidPayoutWalletAddress,
  PAYOUT_NON_DESTINATION_ADDRESSES,
  PayoutDomainError,
  resolvePayoutRail,
  type ImmutablePayoutDestination,
  type PayoutChain,
  type PayoutRail,
} from "../domain/index.js";
import { normalizeChainAddress } from "./chain/addresses.js";

/** P-09F: the firm's own payout wallet per chain, as configured (`PAYOUT_FIRM_WALLET_*`). */
export type PayoutFirmWallets = Readonly<Record<PayoutChain, string | null>>;

/** The configured firm wallets, read from the API configuration on first use and then kept. */
export function configuredPayoutFirmWallets(
  load: () => Pick<ApiConfig, "payoutReconciliation"> = loadApiConfig,
): () => PayoutFirmWallets {
  let wallets: PayoutFirmWallets | undefined;
  return () => {
    if (wallets === undefined) {
      const { chains } = load().payoutReconciliation;
      wallets = Object.freeze({
        BTC: chains.BTC.firmWallet,
        TRON: chains.TRON.firmWallet,
        ETHEREUM: chains.ETHEREUM.firmWallet,
        BSC: chains.BSC.firmWallet,
      });
    }
    return wallets;
  };
}

/** One key controls an EVM address on both EVM chains, so their firm wallets are refused on both. */
const FIRM_WALLET_CHAINS: Readonly<Record<PayoutChain, readonly PayoutChain[]>> = {
  BTC: ["BTC"],
  TRON: ["TRON"],
  ETHEREUM: ["ETHEREUM", "BSC"],
  BSC: ["ETHEREUM", "BSC"],
};

function invalidDestination(): PayoutDomainError {
  return new PayoutDomainError(
    "PAYOUT_DESTINATION_INVALID" as ErrorCode,
    "Payout wallet is invalid",
  );
}

/**
 * P-02 (D-05): the destination as the payout stores it, with the network in its canonical form
 * (TRC20, tron, TRON_TRC20 all become TRON_TRC20). Refuses asset/network pairs outside the rail.
 * P-09B: also refuses a wallet that is not a valid address for that network, so a service path
 * that skips the HTTP schema cannot store one (`PAYOUT_DESTINATION_INVALID`).
 * P-09F: also refuses an address no trader can own: a USDT token contract, a zero or burn address
 * (`PAYOUT_NON_DESTINATION_ADDRESSES`) or the firm's own payout wallet. `firmWallets` is read only
 * after the other checks pass; an unset or malformed firm wallet refuses nothing (the production
 * start-up check, P-06, requires valid ones), while a configuration that cannot be read throws.
 */
export function canonicalPayoutDestination(
  destination: ImmutablePayoutDestination,
  firmWallets: () => PayoutFirmWallets,
): ImmutablePayoutDestination {
  const rail = assertPayoutRail(destination.asset, destination.network);
  if (!isValidPayoutWalletAddress(destination.asset, rail.network, destination.walletNormalized))
    throw invalidDestination();
  const wallet = normalizeChainAddress(rail.chain, destination.walletNormalized);
  const sameAs = (address: string | null) =>
    address !== null && normalizeChainAddress(rail.chain, address) === wallet;
  if (wallet === null || PAYOUT_NON_DESTINATION_ADDRESSES[rail.chain].some(sameAs))
    throw invalidDestination();
  const firm = firmWallets();
  if (FIRM_WALLET_CHAINS[rail.chain].some((chain) => sameAs(firm[chain])))
    throw invalidDestination();
  return Object.freeze({ ...destination, network: rail.network });
}

/** The payout's rail, or a stable refusal for a payout whose network D-05 does not allow. */
export function payoutRailOrRefuse(payout: { asset: string; network: string }): PayoutRail {
  const rail = resolvePayoutRail(payout.asset, payout.network);
  if (rail === null) throw new Error("PAYOUT_NETWORK_UNSUPPORTED");
  return rail;
}

/** The unique index of migration 0055: one on-chain transaction settles at most one payout. */
export const PAYOUT_TX_REFERENCE_INDEX = "payout_provider_transfers_network_reference_unique";

/**
 * Review M-2: a transaction reference already recorded for another payout on the same network is
 * refused (`PAYOUT_TX_REFERENCE_ALREADY_USED`), whatever its letter case. Without this a pasted
 * hash of an earlier transfer to the same wallet and amount would reconcile as MATCHED for a
 * payout nobody paid. The database index is the backstop for two concurrent attempts.
 */
export async function assertTxReferenceUnused(
  transaction: Pick<DatabaseTransaction, "query">,
  payout: { readonly id: string; readonly asset: string; readonly network: string },
  reference: string,
): Promise<void> {
  const rail = payoutRailOrRefuse(payout);
  const used = await transaction.query(
    `SELECT 1 FROM payout_provider_transfers
      WHERE network=$1 AND lower(provider_reference)=lower($2) AND payout_id<>$3 LIMIT 1`,
    [rail.network, reference, payout.id],
  );
  if (used.rowCount !== 0) throw new Error("PAYOUT_TX_REFERENCE_ALREADY_USED");
}

/** Maps a lost race on the unique index to the same stable refusal. */
export function rethrowDuplicateTxReference(error: unknown): never {
  if (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "23505" &&
    (error as { constraint?: unknown }).constraint === PAYOUT_TX_REFERENCE_INDEX
  )
    throw new Error("PAYOUT_TX_REFERENCE_ALREADY_USED");
  throw error;
}

/** "Mark paid" evidence: the known rail and a transaction reference of the payout network's shape. */
export function validatePaidEvidence(
  payout: { asset: string; network: string },
  input: { provider: string; providerReference: string },
): { provider: string; providerReference: string } {
  const rail = payoutRailOrRefuse(payout);
  return {
    provider: assertPayoutProvider(input.provider),
    providerReference: assertPayoutTxReference(rail, input.providerReference),
  };
}

/** decimal.js rounding mode 0: away from zero, which for a positive amount is a ceiling. */
const ROUND_UP = 0;

/**
 * D-53 (review L-10): the USDT amount that is sent for a trader net. The net is computed to 8
 * decimals, but USDT on Tron and Ethereum has 6, so it is rounded UP to the token's decimals (BEP20
 * has 18: no rounding). The firm pays the dust, at most 0.000001 USDT; the net itself, the ledger
 * and the payout row are never changed. Decimal arithmetic only.
 */
export function usdtQuantityForNet(net: string, tokenDecimals: number): string {
  return decimalFromString(net).toDecimalPlaces(tokenDecimals, ROUND_UP).toFixed();
}

/** The quantity the chain must show for this payout's USDT transfer, or null for BTC. */
export function expectedUsdtQuantity(rail: PayoutRail, net: string | null): string | null {
  if (rail.token === null || net === null) return null;
  return usdtQuantityForNet(net, rail.token.decimals);
}

/** One satoshi: the smallest BTC unit. A BTC quantity has at most 8 decimals. */
const SATOSHI = "0.00000001";
const BTC_DECIMALS = 8;
/** `payout_provider_transfers.btc_usd_rate` is NUMERIC(24,8) (migration 0055). */
const RATE_DECIMALS = 8;

/**
 * D-89 (P-08): the BTC quantity is the trader net divided by the recorded BTC/USD rate, rounded
 * down or up to whole satoshis. Checked by comparing products, never by dividing:
 * |quantity x rate - net| < 1 satoshi x rate (strict, so a net / rate on the grid allows only that
 * quantity). The 64-digit money Decimal (`moneyFromString`) keeps every NUMERIC(24,8) product exact;
 * a value outside NUMERIC(24,8), including a rate with more than 8 decimals (P-08B), cannot be
 * recorded as checked and is refused the same way.
 */
function btcQuantityMatchesNet(quantity: string, rate: string, net: string): boolean {
  let exact;
  try {
    exact = {
      quantity: moneyFromString(quantity),
      rate: moneyFromString(rate),
      net: moneyFromString(net),
    };
  } catch (error: unknown) {
    if (error instanceof RollingQuoteError) return false;
    throw error;
  }
  if (exact.quantity.decimalPlaces() > BTC_DECIMALS) return false;
  // P-08B: the rate is stored as NUMERIC(24,8); a finer rate would be recorded rounded, so the
  // evidence would differ from the rate checked here.
  if (exact.rate.decimalPlaces() > RATE_DECIMALS) return false;
  return exact.quantity
    .times(exact.rate)
    .minus(exact.net)
    .abs()
    .lessThan(exact.rate.times(SATOSHI));
}

/**
 * D-48 / D-53: what a paid payout must show on chain. USDT: the trader net (1 USDT = 1 USD, the
 * firm pays the network fee) rounded up to the token's decimals, so the recorded quantity is that
 * value, not whatever is typed.
 * BTC: the admin records the BTC quantity and the BTC/USD rate used; the chain must match the
 * quantity, and D-89 binds the quantity to net / rate within one satoshi
 * (`PAYOUT_BTC_QUANTITY_RATE_MISMATCH`). The rate itself is not compared with a market price.
 */
export function validatePaidAmount(
  rail: PayoutRail,
  payout: { trader_net_amount: string | null },
  input: { assetQuantity: string; btcUsdRate?: string | undefined },
): { assetQuantity: string; btcUsdRate: string | null } {
  if (payout.trader_net_amount === null) throw new Error("PAYOUT_INVALID_STATE");
  if (rail.asset === "USDT") {
    if (input.btcUsdRate !== undefined) throw new Error("PAYOUT_BTC_RATE_NOT_APPLICABLE");
    const required = expectedUsdtQuantity(rail, payout.trader_net_amount);
    if (required === null || !decimalFromString(input.assetQuantity).equals(required))
      throw new Error("PAYOUT_ASSET_QUANTITY_MISMATCH");
    return { assetQuantity: input.assetQuantity, btcUsdRate: null };
  }
  if (input.btcUsdRate === undefined || !decimalFromString(input.btcUsdRate).greaterThan(0))
    throw new Error("PAYOUT_BTC_RATE_REQUIRED");
  if (!decimalFromString(input.assetQuantity).greaterThan(0))
    throw new Error("PAYOUT_ASSET_QUANTITY_MISMATCH");
  if (!btcQuantityMatchesNet(input.assetQuantity, input.btcUsdRate, payout.trader_net_amount))
    throw new Error("PAYOUT_BTC_QUANTITY_RATE_MISMATCH");
  return { assetQuantity: input.assetQuantity, btcUsdRate: input.btcUsdRate };
}

/**
 * The fingerprint stored with a transfer and compared on replay and resolution. The BTC/USD rate
 * joins it only when present, so a USDT fingerprint keeps its original shape.
 */
export function transferRequestFingerprint(input: {
  readonly payoutId: string;
  readonly provider: string;
  readonly providerReference: string;
  readonly assetQuantity: string;
  readonly btcUsdRate?: string | null | undefined;
}): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        payoutId: input.payoutId,
        provider: input.provider,
        providerReference: input.providerReference,
        assetQuantity: input.assetQuantity,
        ...(input.btcUsdRate === undefined || input.btcUsdRate === null
          ? {}
          : { btcUsdRate: input.btcUsdRate }),
      }),
      "utf8",
    )
    .digest("hex");
}
