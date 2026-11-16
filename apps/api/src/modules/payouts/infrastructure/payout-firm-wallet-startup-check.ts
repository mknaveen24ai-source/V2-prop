import type { OnApplicationBootstrap } from "@nestjs/common";
import type { ApiConfig } from "@propfirm/config/server";
import { PAYOUT_RAILS, type PayoutChain } from "../domain/payout-rail.js";
import { normalizeChainAddress } from "./chain/addresses.js";

/** The environment key that holds each chain's firm wallet (packages/config/src/server.ts). */
export const PAYOUT_FIRM_WALLET_KEYS = Object.freeze({
  BTC: "PAYOUT_FIRM_WALLET_BTC",
  TRON: "PAYOUT_FIRM_WALLET_TRON",
  ETHEREUM: "PAYOUT_FIRM_WALLET_ETHEREUM",
  BSC: "PAYOUT_FIRM_WALLET_BSC",
} as const satisfies Record<PayoutChain, string>);

type FirmWalletConfig = Pick<ApiConfig, "appEnv" | "payoutReconciliation">;

/**
 * Known non-wallets refused in production, compared in normalized form: the rehearsal placeholders
 * (deploy/rehearsal/fill-env.mjs) and the zero addresses. Nobody holds their keys, so a firm wallet
 * set to one of them is a copied placeholder, not the firm's wallet.
 */
const PLACEHOLDER_SOURCES: Readonly<Record<PayoutChain, readonly string[]>> = {
  BTC: ["1111111111111111111114oLvT2"],
  TRON: ["T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb"],
  ETHEREUM: [
    "0x000000000000000000000000000000000000dEaD",
    "0x0000000000000000000000000000000000000000",
  ],
  BSC: ["0x000000000000000000000000000000000000dEaD", "0x0000000000000000000000000000000000000000"],
};
const placeholderSet = (chain: PayoutChain): ReadonlySet<string | null> =>
  new Set(PLACEHOLDER_SOURCES[chain].map((address) => normalizeChainAddress(chain, address)));
const PLACEHOLDER_WALLETS: Readonly<Record<PayoutChain, ReadonlySet<string | null>>> = {
  BTC: placeholderSet("BTC"),
  TRON: placeholderSet("TRON"),
  ETHEREUM: placeholderSet("ETHEREUM"),
  BSC: placeholderSet("BSC"),
};

export interface PayoutFirmWalletProblems {
  readonly missing: readonly string[];
  readonly invalid: readonly string[];
  readonly placeholder: readonly string[];
}

/** Names the bad keys only; an address is never part of the message or the error object. */
export class PayoutFirmWalletConfigurationError extends Error {
  override readonly name = "PayoutFirmWalletConfigurationError";

  constructor(
    readonly missing: readonly string[],
    readonly invalid: readonly string[],
    readonly placeholder: readonly string[] = [],
  ) {
    const parts = [
      ...(missing.length > 0 ? [`missing ${missing.join(", ")}`] : []),
      ...(invalid.length > 0 ? [`invalid ${invalid.join(", ")}`] : []),
      ...(placeholder.length > 0 ? [`placeholder ${placeholder.join(", ")}`] : []),
    ];
    super(`PAYOUT_FIRM_WALLET_CHECK_FAILED: ${parts.join("; ")}`);
  }
}

/**
 * P-06: in production every payout rail (all of PAYOUT_RAILS are always offered, D-05) needs a
 * firm wallet that is a valid address of its own chain, checked with the chain verifier's own
 * `normalizeChainAddress`, and that is not a known placeholder or zero address. Other environments
 * are unchanged: nothing is reported there (the staging rehearsal runs on the placeholders).
 */
export function findPayoutFirmWalletProblems(config: FirmWalletConfig): PayoutFirmWalletProblems {
  if (config.appEnv !== "production") return { missing: [], invalid: [], placeholder: [] };
  const missing: string[] = [];
  const invalid: string[] = [];
  const placeholder: string[] = [];
  const chains = [...new Set(Object.values(PAYOUT_RAILS).map((rail) => rail.chain))];
  for (const chain of chains) {
    const wallet = config.payoutReconciliation.chains[chain].firmWallet;
    if (wallet === null || wallet.trim() === "") {
      missing.push(PAYOUT_FIRM_WALLET_KEYS[chain]);
      continue;
    }
    const normalized = normalizeChainAddress(chain, wallet);
    if (normalized === null) invalid.push(PAYOUT_FIRM_WALLET_KEYS[chain]);
    else if (PLACEHOLDER_WALLETS[chain].has(normalized))
      placeholder.push(PAYOUT_FIRM_WALLET_KEYS[chain]);
  }
  return { missing, invalid, placeholder };
}

/**
 * Refuses API start in production when a firm wallet is missing or malformed. Without it the
 * chain verifier would skip the sender test (missing) and a transfer from any address could prove
 * a payout, or would throw on every verification of that chain (malformed), or would never match
 * a real payout (placeholder).
 */
export class PayoutFirmWalletStartupCheck implements OnApplicationBootstrap {
  constructor(private readonly config: FirmWalletConfig) {}

  onApplicationBootstrap(): void {
    const { missing, invalid, placeholder } = findPayoutFirmWalletProblems(this.config);
    if (missing.length > 0 || invalid.length > 0 || placeholder.length > 0)
      throw new PayoutFirmWalletConfigurationError(missing, invalid, placeholder);
  }
}
