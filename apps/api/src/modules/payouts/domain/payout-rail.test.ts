import { describe, expect, it } from "vitest";
import {
  MANUAL_FIRM_WALLET_RAIL,
  PAYOUT_RAILS,
  USDT_TOKENS,
  assertPayoutProvider,
  assertPayoutRail,
  assertPayoutTxReference,
  normalizePayoutTxReference,
  resolvePayoutRail,
} from "./payout-rail.js";

const HEX = "ab".repeat(32);

describe("P-02 payout rail (D-05)", () => {
  it.each([
    ["BTC", "BTC", "BITCOIN_MAINNET"],
    ["BTC", "bitcoin", "BITCOIN_MAINNET"],
    ["BTC", " Bitcoin-Mainnet ", "BITCOIN_MAINNET"],
    ["USDT", "TRC20", "TRON_TRC20"],
    ["USDT", "tron", "TRON_TRC20"],
    ["USDT", "TRON_TRC20", "TRON_TRC20"],
    ["USDT", "ERC20", "ETHEREUM_ERC20"],
    ["USDT", "ethereum", "ETHEREUM_ERC20"],
    ["USDT", "BEP20", "BSC_BEP20"],
    ["USDT", "BSC", "BSC_BEP20"],
    ["USDT", "bsc bep20", "BSC_BEP20"],
  ])("accepts %s on %s as %s", (asset, network, canonical) => {
    expect(resolvePayoutRail(asset, network)?.network).toBe(canonical);
  });

  it.each([
    ["USDT", "BITCOIN_MAINNET"],
    ["BTC", "TRON_TRC20"],
    ["USDT", "POLYGON_POS"],
    ["USDT", "SOLANA"],
    ["ETH", "ERC20"],
    ["USDT", ""],
  ])("refuses %s on %s", (asset, network) => {
    expect(resolvePayoutRail(asset, network)).toBeNull();
    expect(() => assertPayoutRail(asset, network)).toThrow("PAYOUT_NETWORK_UNSUPPORTED");
  });

  it("has exactly the four D-05 rails with the verified USDT contracts", () => {
    expect(Object.keys(PAYOUT_RAILS).sort()).toEqual([
      "BITCOIN_MAINNET",
      "BSC_BEP20",
      "ETHEREUM_ERC20",
      "TRON_TRC20",
    ]);
    expect(USDT_TOKENS.ETHEREUM).toEqual({
      contract: "0xdac17f958d2ee523a2206206994597c13d831ec7",
      decimals: 6,
    });
    expect(USDT_TOKENS.BSC).toEqual({
      contract: "0x55d398326f99059ff775485246999027b3197955",
      decimals: 18,
    });
    expect(USDT_TOKENS.TRON).toEqual({
      contract: "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t",
      decimals: 6,
    });
  });

  it("requires a network-shaped transaction reference and lower-cases it", () => {
    const bitcoin = PAYOUT_RAILS.BITCOIN_MAINNET;
    const tron = PAYOUT_RAILS.TRON_TRC20;
    const ethereum = PAYOUT_RAILS.ETHEREUM_ERC20;
    const bsc = PAYOUT_RAILS.BSC_BEP20;
    expect(assertPayoutTxReference(bitcoin, HEX.toUpperCase())).toBe(HEX);
    expect(assertPayoutTxReference(tron, ` ${HEX} `)).toBe(HEX);
    expect(assertPayoutTxReference(ethereum, `0x${HEX}`)).toBe(`0x${HEX}`);
    expect(assertPayoutTxReference(bsc, `0x${HEX}`)).toBe(`0x${HEX}`);
    for (const [rail, bad] of [
      [bitcoin, `0x${HEX}`],
      [tron, `0x${HEX}`],
      [ethereum, HEX],
      [bsc, HEX],
      [tron, "provider-reference"],
      [bitcoin, HEX.slice(1)],
      [ethereum, `0x${HEX}00`],
      [tron, ""],
    ] as const) {
      expect(normalizePayoutTxReference(rail, bad)).toBeNull();
      expect(() => assertPayoutTxReference(rail, bad)).toThrow("PAYOUT_TX_REFERENCE_INVALID");
    }
  });

  it("knows one rail: the manual transfer from the firm wallet", () => {
    expect(assertPayoutProvider(" manual_firm_wallet ")).toBe(MANUAL_FIRM_WALLET_RAIL);
    for (const provider of ["TEST_PROVIDER", "FIREBLOCKS", "", "MANUAL"])
      expect(() => assertPayoutProvider(provider)).toThrow("PAYOUT_RAIL_UNKNOWN");
  });
});
