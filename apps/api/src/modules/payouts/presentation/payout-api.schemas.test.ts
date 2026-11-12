import { describe, expect, it } from "vitest";
import {
  requestCompetitionPrizePayoutSchema,
  requestUniversalPayoutSchema,
} from "./payout-api.schemas.js";

const TRON = "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t";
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
});
