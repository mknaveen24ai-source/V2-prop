import { describe, expect, it } from "vitest";
import {
  requestCompetitionPrizePayoutSchema,
  requestUniversalPayoutSchema,
} from "./payout-api.schemas.js";
import { isPayoutNonDestinationAddress } from "../domain/payout-wallet-address.js";

const TRON = "TJEh7TX8sNj5uq4hXKyYdTrnGmeeG48top";
const USDT_TRON_CONTRACT = "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t";
const EVM = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed";
const ID = "11111111-1111-4111-8111-111111111111";

function universal(asset: string, network: string, wallet: string, confirmWallet = wallet) {
  return requestUniversalPayoutSchema.safeParse({
    fundedAccountId: ID,
    requestedAmount: "10.00000000",
    password: "x",
    destination: { asset, network, wallet, confirmWallet },
  });
}

function prize(asset: string, network: string, wallet: string) {
  return requestCompetitionPrizePayoutSchema.safeParse({
    awardId: ID,
    password: "x",
    destination: { asset, network, wallet, confirmWallet: wallet },
  });
}

describe("P-09 payout request wallet validation", () => {
  it("accepts a valid address for its network (surrounding whitespace is trimmed)", () => {
    expect(universal("USDT", "TRC20", TRON).success).toBe(true);
    expect(universal("USDT", "ERC20", ` ${EVM} `).success).toBe(true);
    expect(prize("USDT", "BEP20", EVM.toLowerCase()).success).toBe(true);
  });

  it("rejects an address of another network, with the issue on the wallet field", () => {
    const result = universal("USDT", "TRC20", EVM);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((i) => i.path.join("."))).toContain("destination.wallet");
    }
    expect(universal("USDT", "ERC20", TRON).success).toBe(false);
    expect(prize("USDT", "TRC20", EVM).success).toBe(false);
  });

  it("rejects a bad checksum and a wrong length", () => {
    expect(universal("USDT", "TRC20", `${TRON.slice(0, -1)}7`).success).toBe(false);
    expect(universal("USDT", "ERC20", `0x5AAeb6053F3E94C9b9A09f33669435E7Ef1BeAed`).success).toBe(
      false,
    );
    expect(prize("USDT", "ERC20", EVM.slice(0, -2)).success).toBe(false);
  });

  it("rejects an unknown network and an asset that does not match the network", () => {
    expect(universal("USDT", "SOLANA", TRON).success).toBe(false);
    expect(universal("BTC", "TRC20", TRON).success).toBe(false);
    expect(prize("USDT", "BTC", TRON).success).toBe(false);
  });

  it("reports an unknown network at destination.network, and only one issue", () => {
    const result = universal("USDT", "SOLANA", TRON);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((i) => i.path.join("."))).toEqual(["destination.network"]);
    }
  });

  it("rejects inner whitespace", () => {
    expect(universal("USDT", "TRC20", `${TRON.slice(0, 10)} ${TRON.slice(10)}`).success).toBe(
      false,
    );
  });

  it("rejects a token contract, a zero address and a burn address at destination.wallet (P-09G)", () => {
    const refused: readonly [string, string, string][] = [
      ["USDT", "TRC20", USDT_TRON_CONTRACT],
      ["USDT", "TRC20", "T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb"],
      ["USDT", "ERC20", "0xdAC17F958D2ee523a2206206994597C13D831ec7"],
      ["USDT", "BEP20", "0xdac17f958d2ee523a2206206994597c13d831ec7"],
      ["USDT", "BEP20", "0x000000000000000000000000000000000000dEaD"],
      ["USDT", "ERC20", "0x0000000000000000000000000000000000000000"],
      ["BTC", "BTC", "1BitcoinEaterAddressDontSendf59kuE"],
      ["BTC", "BTC", "1111111111111111111114oLvT2"],
    ];
    for (const [asset, network, wallet] of refused) {
      const result = universal(asset, network, wallet);
      expect(result.success, `${network} ${wallet}`).toBe(false);
      if (!result.success) {
        expect(result.error.issues.map((i) => i.path.join("."))).toEqual(["destination.wallet"]);
      }
      expect(prize(asset, network, wallet).success, `prize ${network} ${wallet}`).toBe(false);
    }
  });

  it("still accepts a different valid wallet next to the refused list (P-09G)", () => {
    expect(isPayoutNonDestinationAddress("USDT", "TRC20", TRON)).toBe(false);
    expect(isPayoutNonDestinationAddress("USDT", "TRC20", USDT_TRON_CONTRACT)).toBe(true);
    expect(isPayoutNonDestinationAddress("USDT", "ERC20", EVM)).toBe(false);
    expect(isPayoutNonDestinationAddress("USDT", "SOLANA", USDT_TRON_CONTRACT)).toBe(false);
  });
});
