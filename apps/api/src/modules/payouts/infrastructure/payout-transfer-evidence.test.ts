import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { publicException } from "../../../platform/http/api-error.filter.js";
import { toHttpError } from "../../affiliates/affiliate-http-errors.js";
import { AffiliateWithdrawalService } from "../../affiliates/affiliate-withdrawal-service.js";
import {
  confirmPayoutDestination,
  isValidPayoutWalletAddress,
  normalizeWallet,
  type PayoutAsset,
} from "../domain/index.js";
import { PAYOUT_RAILS } from "../domain/payout-rail.js";
import { DrizzleCompetitionPrizePayoutService } from "./drizzle-competition-prize-payout-service.js";
import { DrizzleUniversalPayoutService } from "./drizzle-universal-payout-service.js";
import {
  PAYOUT_TX_REFERENCE_INDEX,
  assertTxReferenceUnused,
  canonicalPayoutDestination,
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

/**
 * P-09B: the wallet format of the rail is enforced in the domain, not only in the HTTP schema. Each
 * wallet below passes `normalizeWallet` (8-256 characters of A-Z a-z 0-9 : _ -) but is not a valid
 * address for the named network.
 */
const MALFORMED: readonly { asset: PayoutAsset; network: string; wallet: string }[] = [
  { asset: "BTC", network: "BITCOIN", wallet: "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNb" },
  { asset: "BTC", network: "BTC", wallet: "bc1qtestwallet000000000000000001" },
  { asset: "BTC", network: "BITCOIN_MAINNET", wallet: "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t" },
  { asset: "USDT", network: "TRC20", wallet: "TXunitTestWallet0000000000000001" },
  { asset: "USDT", network: "TRON", wallet: "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6u" },
  { asset: "USDT", network: "TRC20", wallet: "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed" },
  { asset: "USDT", network: "ERC20", wallet: "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD" },
  { asset: "USDT", network: "ETHEREUM", wallet: "0xtestwallet0001" },
  { asset: "USDT", network: "BEP20", wallet: "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD" },
  { asset: "USDT", network: "BSC", wallet: "0x00000000000000000000000000000000000000001" },
];

const VALID: readonly { asset: PayoutAsset; network: string; wallet: string; canonical: string }[] =
  [
    {
      asset: "BTC",
      network: "bitcoin",
      wallet: "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa",
      canonical: "BITCOIN_MAINNET",
    },
    {
      asset: "BTC",
      network: "BTC",
      wallet: "3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy",
      canonical: "BITCOIN_MAINNET",
    },
    {
      asset: "BTC",
      network: "BITCOIN_MAINNET",
      wallet: "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq",
      canonical: "BITCOIN_MAINNET",
    },
    {
      asset: "USDT",
      network: "trc20",
      wallet: "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t",
      canonical: "TRON_TRC20",
    },
    {
      asset: "USDT",
      network: "ERC20",
      wallet: "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed",
      canonical: "ETHEREUM_ERC20",
    },
    {
      asset: "USDT",
      network: "BEP20",
      wallet: "0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359",
      canonical: "BSC_BEP20",
    },
  ];

function destinationOf(row: { asset: PayoutAsset; network: string; wallet: string }) {
  return { asset: row.asset, network: row.network, wallet: row.wallet, confirmWallet: row.wallet };
}

/** A database that records every access and refuses it, to prove nothing is read or written. */
function untouchedDatabase() {
  const touched: PropertyKey[] = [];
  const database = new Proxy(
    {},
    {
      get(_target, property) {
        touched.push(property);
        throw new Error("DATABASE_TOUCHED");
      },
    },
  );
  return { database: database as never, touched };
}

const protection = {
  keyring: {
    current: { id: "k1", keyBase64: Buffer.alloc(32, 7).toString("base64") },
    previous: [],
  },
} as never;

describe("P-09B the rail's wallet format is enforced in the domain", () => {
  it("the fixtures pass normalizeWallet and fail the network's real format", () => {
    for (const row of MALFORMED) {
      expect(normalizeWallet(row.wallet), row.wallet).toBe(row.wallet);
      expect(isValidPayoutWalletAddress(row.asset, row.network, row.wallet), row.wallet).toBe(
        false,
      );
    }
  });

  it("refuses a malformed wallet on every rail with the stable PAYOUT_DESTINATION_INVALID", () => {
    for (const row of MALFORMED) {
      expect(
        () => canonicalPayoutDestination(confirmPayoutDestination(destinationOf(row))),
        `${row.asset}/${row.network} ${row.wallet}`,
      ).toThrow(
        expect.objectContaining({ name: "PayoutDomainError", code: "PAYOUT_DESTINATION_INVALID" }),
      );
    }
  });

  it("keeps a valid wallet and returns the canonical network", () => {
    for (const row of VALID) {
      expect(canonicalPayoutDestination(confirmPayoutDestination(destinationOf(row)))).toEqual({
        asset: row.asset,
        network: row.canonical,
        walletNormalized: row.wallet,
      });
    }
  });

  it("still refuses an asset/network pair outside the rails before the wallet check", () => {
    expect(() =>
      canonicalPayoutDestination(
        confirmPayoutDestination(
          destinationOf({
            asset: "USDT",
            network: "SOLANA",
            wallet: "TXunitTestWallet0000000000000001",
          }),
        ),
      ),
    ).toThrow("PAYOUT_NETWORK_UNSUPPORTED");
  });

  it("each request service refuses a malformed wallet before any database access", async () => {
    for (const row of MALFORMED) {
      const destination = destinationOf(row);
      const universal = untouchedDatabase();
      await expect(
        (async () =>
          new DrizzleUniversalPayoutService(
            universal.database,
            protection,
            {} as never,
            {} as never,
          ).request({
            userId: "user-1",
            fundedAccountId: "11111111-1111-4111-8111-111111111111",
            requestedAmount: "100.00000000",
            destination,
            idempotencyKey: "payout-key-0001",
            passwordReentryVerified: true,
            requestedAt: new Date(),
          }))(),
        `universal ${row.wallet}`,
      ).rejects.toMatchObject({ code: "PAYOUT_DESTINATION_INVALID" });
      expect(universal.touched).toEqual([]);

      const prize = untouchedDatabase();
      await expect(
        (async () =>
          new DrizzleCompetitionPrizePayoutService(
            prize.database,
            protection,
            {} as never,
            {} as never,
          ).request({
            userId: "user-1",
            awardId: "22222222-2222-4222-8222-222222222222",
            destination,
            idempotencyKey: "prize-key-0001",
            passwordReentryVerified: true,
            requestedAt: new Date(),
          }))(),
        `competition prize ${row.wallet}`,
      ).rejects.toMatchObject({ code: "PAYOUT_DESTINATION_INVALID" });
      expect(prize.touched).toEqual([]);

      const affiliate = untouchedDatabase();
      await expect(
        new AffiliateWithdrawalService(affiliate.database, protection).request("user-1", {
          amount: "100.00000000",
          destination,
          idempotencyKey: "withdrawal-key-0001",
        }),
        `affiliate withdrawal ${row.wallet}`,
      ).rejects.toMatchObject({ code: "PAYOUT_DESTINATION_INVALID" });
      expect(affiliate.touched).toEqual([]);
    }
  });

  it("the refusal reaches the client as a 4xx PAYOUT_DESTINATION_INVALID, never a 500", () => {
    let refusal: unknown;
    try {
      canonicalPayoutDestination(confirmPayoutDestination(destinationOf(MALFORMED[3]!)));
    } catch (error: unknown) {
      refusal = error;
    }
    let shortWallet: unknown;
    try {
      normalizeWallet("short");
    } catch (error: unknown) {
      shortWallet = error;
    }
    // Payout controllers: the global filter. Affiliate controller: toHttpError, then the filter.
    for (const mapped of [publicException(refusal), publicException(toHttpError(refusal))]) {
      expect(mapped.code).toBe("PAYOUT_DESTINATION_INVALID");
      expect(mapped.status).toBeGreaterThanOrEqual(400);
      expect(mapped.status).toBeLessThan(500);
      // The same answer as the existing domain refusal of a malformed wallet.
      expect(mapped.status).toBe(publicException(shortWallet).status);
    }
  });
});
