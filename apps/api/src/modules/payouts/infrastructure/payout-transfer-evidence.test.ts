import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { PAYOUT_RAILS } from "../domain/payout-rail.js";
import {
  PAYOUT_TX_REFERENCE_INDEX,
  assertTxReferenceUnused,
  expectedUsdtQuantity,
  rethrowDuplicateTxReference,
  usdtQuantityForNet,
  validatePaidAmount,
} from "./payout-transfer-evidence.js";

const reference = "ab".repeat(32);

function transaction(rowCount: number) {
  const query = vi.fn(() => Promise.resolve({ rowCount, rows: [] }));
  return { query: query as never, calls: query.mock.calls as unknown as [string, unknown[]][] };
}

describe("review M-2 one transaction, one payout", () => {
  it("looks for the reference on the payout's canonical network, case-insensitively, among other payouts", async () => {
    const free = transaction(0);
    await expect(
      assertTxReferenceUnused(
        free,
        { id: "payout-1", asset: "USDT", network: "trc20" },
        reference.toUpperCase(),
      ),
    ).resolves.toBeUndefined();
    const [text, parameters] = free.calls[0]!;
    expect(text).toContain("lower(provider_reference)=lower($2)");
    expect(text).toContain("payout_id<>$3");
    expect(parameters).toEqual(["TRON_TRC20", reference.toUpperCase(), "payout-1"]);
  });

  it("refuses a reference another payout already uses, and an unsupported network", async () => {
    await expect(
      assertTxReferenceUnused(
        transaction(1),
        { id: "payout-2", asset: "BTC", network: "BITCOIN_MAINNET" },
        reference,
      ),
    ).rejects.toThrow("PAYOUT_TX_REFERENCE_ALREADY_USED");
    await expect(
      assertTxReferenceUnused(
        transaction(0),
        { id: "p", asset: "USDT", network: "SOLANA" },
        reference,
      ),
    ).rejects.toThrow("PAYOUT_NETWORK_UNSUPPORTED");
  });

  it("maps only a lost race on the unique index to the stable code", () => {
    expect(() =>
      rethrowDuplicateTxReference({ code: "23505", constraint: PAYOUT_TX_REFERENCE_INDEX }),
    ).toThrow("PAYOUT_TX_REFERENCE_ALREADY_USED");
    const other = { code: "23505", constraint: "payout_provider_transfers_payout_id_unique" };
    expect(() => rethrowDuplicateTxReference(other)).toThrow();
    try {
      rethrowDuplicateTxReference(other);
    } catch (error) {
      expect(error).toBe(other);
    }
  });

  it("is applied by both payout services before they record a transfer", () => {
    for (const file of [
      "drizzle-universal-payout-service.ts",
      "drizzle-competition-prize-payout-service.ts",
    ]) {
      const source = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
      expect(source, file).toContain(
        "assertTxReferenceUnused(transaction, payout, input.providerReference)",
      );
      expect(source, file).toContain(".catch(rethrowDuplicateTxReference)");
    }
  });
});

describe("D-53 USDT amount rounded up to the token's decimals", () => {
  it("rounds up, never down, and leaves 6-decimal and 18-decimal-safe nets alone", () => {
    expect(usdtQuantityForNet("123.45678901", 6)).toBe("123.45679");
    expect(usdtQuantityForNet("123.45678900", 6)).toBe("123.456789");
    expect(usdtQuantityForNet("123.456789", 6)).toBe("123.456789");
    expect(usdtQuantityForNet("60.00000000", 6)).toBe("60");
    // The smallest unit of dust still costs one unit: the firm pays up to 0.000001 USDT.
    expect(usdtQuantityForNet("0.00000001", 6)).toBe("0.000001");
    expect(usdtQuantityForNet("5.0000001", 6)).toBe("5.000001");
    // BEP20 has 18 decimals: an 8-decimal net is unchanged.
    expect(usdtQuantityForNet("123.45678901", 18)).toBe("123.45678901");
    expect(expectedUsdtQuantity(PAYOUT_RAILS.TRON_TRC20, "123.45678901")).toBe("123.45679");
    expect(expectedUsdtQuantity(PAYOUT_RAILS.ETHEREUM_ERC20, "123.45678901")).toBe("123.45679");
    expect(expectedUsdtQuantity(PAYOUT_RAILS.BSC_BEP20, "123.45678901")).toBe("123.45678901");
    expect(expectedUsdtQuantity(PAYOUT_RAILS.BITCOIN_MAINNET, "123.45678901")).toBeNull();
    expect(expectedUsdtQuantity(PAYOUT_RAILS.TRON_TRC20, null)).toBeNull();
  });

  it("makes markPaid require exactly that quantity on 6-decimal chains and the net on BEP20", () => {
    const payout = { trader_net_amount: "123.45678901" };
    for (const rail of [PAYOUT_RAILS.TRON_TRC20, PAYOUT_RAILS.ETHEREUM_ERC20]) {
      expect(validatePaidAmount(rail, payout, { assetQuantity: "123.456790" })).toEqual({
        assetQuantity: "123.456790",
        btcUsdRate: null,
      });
      for (const wrong of ["123.456789", "123.45678901", "123.45679001", "123.45678"])
        expect(() => validatePaidAmount(rail, payout, { assetQuantity: wrong }), wrong).toThrow(
          "PAYOUT_ASSET_QUANTITY_MISMATCH",
        );
    }
    expect(
      validatePaidAmount(PAYOUT_RAILS.BSC_BEP20, payout, { assetQuantity: "123.45678901" })
        .assetQuantity,
    ).toBe("123.45678901");
    expect(() =>
      validatePaidAmount(PAYOUT_RAILS.BSC_BEP20, payout, { assetQuantity: "123.456790" }),
    ).toThrow("PAYOUT_ASSET_QUANTITY_MISMATCH");
    // A net that is already 6-decimal is unchanged.
    expect(
      validatePaidAmount(
        PAYOUT_RAILS.TRON_TRC20,
        { trader_net_amount: "60.50000000" },
        {
          assetQuantity: "60.5",
        },
      ).assetQuantity,
    ).toBe("60.5");
  });
});
