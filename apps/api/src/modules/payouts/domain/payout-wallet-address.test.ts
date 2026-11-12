import { describe, expect, it } from "vitest";
import { isValidPayoutWalletAddress, keccak256Hex } from "./payout-wallet-address.js";

const BTC_P2PKH = "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa";
const BTC_P2SH = "3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy";
const BTC_BECH32 = "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq";
const BTC_BECH32M = "bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0";
const TRON = "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t";
const EVM = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed";
const EVM2 = "0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359";

const ok = (asset: string, network: string, wallet: string) =>
  isValidPayoutWalletAddress(asset, network, wallet);

describe("P-09 payout wallet address validation", () => {
  it("computes Keccak-256 (not SHA3-256)", () => {
    expect(keccak256Hex(new Uint8Array())).toBe(
      "c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470",
    );
  });

  it("matches Keccak-256 vectors (@noble/hashes reference)", () => {
    expect(keccak256Hex(new TextEncoder().encode("abc"))).toBe(
      "4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45",
    );
    expect(keccak256Hex(new Uint8Array(200).fill(0x61))).toBe(
      "96ea54061def936c4be90b518992fdc6f12f535068a256229aca54267b4d084d",
    );
  });

  it("accepts real addresses on their own network", () => {
    for (const a of [BTC_P2PKH, BTC_P2SH, BTC_BECH32, BTC_BECH32M, BTC_BECH32.toUpperCase()]) {
      expect(ok("BTC", "BITCOIN_MAINNET", a)).toBe(true);
    }
    expect(ok("USDT", "TRON_TRC20", TRON)).toBe(true);
    expect(ok("USDT", "TRC20", "TLsV52sRDL79HXGGm9yzwKibb6BeruhUzy")).toBe(true);
    expect(ok("USDT", "ETHEREUM_ERC20", EVM)).toBe(true);
    expect(ok("USDT", "ERC20", EVM.toLowerCase())).toBe(true);
    expect(ok("USDT", "BSC_BEP20", `0x${EVM2.slice(2).toUpperCase()}`)).toBe(true);
    expect(ok("USDT", "bep20", EVM2)).toBe(true);
  });

  it("rejects a bad EIP-55 checksum, wrong length and wrong prefix on EVM", () => {
    expect(ok("USDT", "ERC20", `0x5AAeb6053F3E94C9b9A09f33669435E7Ef1BeAed`)).toBe(false);
    expect(ok("USDT", "ERC20", EVM.slice(0, -1))).toBe(false);
    expect(ok("USDT", "ERC20", `${EVM}0`)).toBe(false);
    expect(ok("USDT", "ERC20", EVM.replace("0x", "0X"))).toBe(false);
    expect(ok("USDT", "BEP20", EVM.slice(2))).toBe(false);
    expect(ok("USDT", "BEP20", `0x${"g".repeat(40)}`)).toBe(false);
  });

  it("rejects a bad checksum, wrong prefix or wrong length on Tron", () => {
    expect(ok("USDT", "TRC20", `${TRON.slice(0, -1)}7`)).toBe(false);
    expect(ok("USDT", "TRC20", TRON.slice(0, -1))).toBe(false);
    expect(ok("USDT", "TRC20", `${TRON}x`)).toBe(false);
    expect(ok("USDT", "TRC20", `A${TRON.slice(1)}`)).toBe(false);
  });

  it("rejects bad checksums and wrong shapes on Bitcoin", () => {
    expect(ok("BTC", "BTC", `${BTC_P2PKH.slice(0, -1)}b`)).toBe(false);
    expect(ok("BTC", "BTC", `${BTC_BECH32.slice(0, -1)}p`)).toBe(false);
    expect(ok("BTC", "BTC", BTC_BECH32M.replace("bc1p", "bc1q"))).toBe(false);
    expect(ok("BTC", "BTC", `Bc1${BTC_BECH32.slice(3)}`)).toBe(false);
    expect(ok("BTC", "BTC", `tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx`)).toBe(false);
    expect(ok("BTC", "BTC", BTC_P2PKH.slice(0, 20))).toBe(false);
  });

  it("rejects the address of another network", () => {
    expect(ok("USDT", "TRC20", EVM)).toBe(false);
    expect(ok("USDT", "ERC20", TRON)).toBe(false);
    expect(ok("USDT", "BEP20", BTC_BECH32)).toBe(false);
    expect(ok("BTC", "BTC", EVM)).toBe(false);
    expect(ok("BTC", "BTC", TRON)).toBe(false);
    expect(ok("USDT", "TRC20", BTC_P2PKH)).toBe(false);
  });

  it("rejects surrounding or inner whitespace, unknown networks and wrong asset pairs", () => {
    expect(ok("USDT", "TRC20", ` ${TRON}`)).toBe(false);
    expect(ok("USDT", "ERC20", `${EVM}\n`)).toBe(false);
    expect(ok("USDT", "ERC20", `${EVM.slice(0, 20)} ${EVM.slice(20)}`)).toBe(false);
    expect(ok("USDT", "SOLANA", TRON)).toBe(false);
    expect(ok("USDT", "BTC", BTC_P2PKH)).toBe(false);
    expect(ok("BTC", "TRC20", TRON)).toBe(false);
  });
});
