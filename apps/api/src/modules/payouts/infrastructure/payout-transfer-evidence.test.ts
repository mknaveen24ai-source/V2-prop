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
  configuredPayoutFirmWallets,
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
 * P-08 (D-89): a BTC quantity is the trader net divided by the recorded BTC/USD rate, rounded down
 * or up to 8 decimals. The oracle below is independent of the implementation: plain BigInt
 * integers in satoshis and 10^-8 USD units, `Q*R` against `N*10^8`, no Decimal at all.
 */
const UNITS = 100_000_000n;
const units = (value: string): bigint => {
  const [whole = "0", fraction = ""] = value.split(".");
  if (fraction.length > 8) throw new Error(`oracle: more than 8 decimals in ${value}`);
  return BigInt(whole) * UNITS + BigInt(fraction.padEnd(8, "0"));
};
const fromUnits = (value: bigint): string =>
  `${value / UNITS}.${(value % UNITS).toString().padStart(8, "0")}`;
/** |Q*R - N| < 1 sat * R, all scaled by 10^16 into integers. */
const oracleAccepts = (quantity: string, rate: string, net: string): boolean => {
  const difference = units(quantity) * units(rate) - units(net) * UNITS;
  return (difference < 0n ? -difference : difference) < units(rate);
};
/** floor8(N / R) in satoshis, by integer division. */
const oracleFloor = (net: string, rate: string): bigint => (units(net) * UNITS) / units(rate);

describe("P-08 BTC quantity matches trader net at the recorded rate", () => {
  const btc = PAYOUT_RAILS.BITCOIN_MAINNET;
  const paid = (net: string, assetQuantity: string, btcUsdRate: string) =>
    validatePaidAmount(btc, { trader_net_amount: net }, { assetQuantity, btcUsdRate });
  const MISMATCH = "PAYOUT_BTC_QUANTITY_RATE_MISMATCH";

  it("on the satoshi grid accepts only N/R, and refuses one satoshi either side (strict boundary)", () => {
    // 60 / 100000 = 0.0006 exactly; 0.00060001 * 100000 - 60 = 0.001 = 1 sat * rate: refused.
    expect(paid("60.00000000", "0.00060000", "100000.00000000")).toEqual({
      assetQuantity: "0.00060000",
      btcUsdRate: "100000.00000000",
    });
    for (const quantity of ["0.00060001", "0.00059999"]) {
      expect(oracleAccepts(quantity, "100000.00000000", "60.00000000"), quantity).toBe(false);
      expect(() => paid("60.00000000", quantity, "100000.00000000"), quantity).toThrow(MISMATCH);
    }
  });

  it("off the grid accepts the floor and the ceiling, and refuses one satoshi beyond either", () => {
    // 60 / 70000 = 0.000857142857...: floor 0.00085714, ceiling 0.00085715.
    for (const quantity of ["0.00085714", "0.00085715"])
      expect(paid("60.00000000", quantity, "70000.00000000").assetQuantity, quantity).toBe(
        quantity,
      );
    for (const quantity of ["0.00085713", "0.00085716"])
      expect(() => paid("60.00000000", quantity, "70000.00000000"), quantity).toThrow(MISMATCH);
  });

  it("refuses gross errors: ten times, a tenth, USD typed as BTC, and a rate typo", () => {
    for (const quantity of ["0.00600000", "0.00006000", "60.00000000"])
      expect(() => paid("60.00000000", quantity, "100000.00000000"), quantity).toThrow(MISMATCH);
    expect(() => paid("60.00000000", "0.00060000", "10000.00000000")).toThrow(MISMATCH);
    expect(() => paid("60.00000000", "0.00060000", "1000000.00000000")).toThrow(MISMATCH);
  });

  it("refuses a quantity off the 8-decimal satoshi grid even when it lies between floor and ceiling", () => {
    expect(() => paid("60.00000000", "0.000857145", "70000.00000000")).toThrow(MISMATCH);
    expect(() => paid("60.00000000", "0.000600001", "100000.00000000")).toThrow(MISMATCH);
    // Trailing zeros are not extra decimals.
    expect(paid("60.00000000", "0.0006000000", "100000.00000000").assetQuantity).toBe(
      "0.0006000000",
    );
  });

  it("refuses a rate outside NUMERIC(24,8) with the stable code, not an internal error", () => {
    expect(() => paid("60.00000000", "0.00000001", "10000000000000000.00000000")).toThrow(MISMATCH);
  });

  it("P-08B: refuses a rate with more than 8 decimals, which NUMERIC(24,8) would store rounded", () => {
    // Without the guard 0.00060000 x 100000.000000001 - 60 = 6e-13 < 1 sat x rate would pass, yet
    // the transfer would record 100000.00000000: the stored evidence would not be the rate checked.
    expect(() => paid("60.00000000", "0.00060000", "100000.000000001")).toThrow(MISMATCH);
    expect(() => paid("60.00000000", "0.00085714", "69999.999999995")).toThrow(MISMATCH);
    // Trailing zeros are not extra decimals: the stored value equals the value checked.
    expect(paid("60.00000000", "0.00060000", "100000.000000000").btcUsdRate).toBe(
      "100000.000000000",
    );
  });

  it("matches the BigInt oracle on large values, where 20-digit Decimal arithmetic would round", () => {
    const cases: [string, string][] = [
      ["9999999.99999999", "99999.99999999"],
      ["9999999.99999999", "123456.78901234"],
      ["1234567.89012345", "65432.10987654"],
      ["0.00000001", "99999999.99999999"],
      ["60.00000001", "100000.00000000"],
      ["150.00000000", "149999.99999999"],
    ];
    for (const [net, rate] of cases) {
      const floor = oracleFloor(net, rate);
      const onGrid = floor * units(rate) === units(net) * UNITS;
      const candidates = [floor - 1n, floor, floor + 1n, floor + 2n].filter((q) => q > 0n);
      for (const q of candidates) {
        const quantity = fromUnits(q);
        const expected = q === floor || (q === floor + 1n && !onGrid);
        expect(oracleAccepts(quantity, rate, net), `oracle ${net}/${rate} ${quantity}`).toBe(
          expected,
        );
        if (expected)
          expect(paid(net, quantity, rate).assetQuantity, `${net}/${rate} ${quantity}`).toBe(
            quantity,
          );
        else
          expect(() => paid(net, quantity, rate), `${net}/${rate} ${quantity}`).toThrow(MISMATCH);
      }
    }
  });

  it("keeps the existing refusals and their order, and returns the input strings unchanged", () => {
    const payout = { trader_net_amount: "60.00000000" };
    expect(() => validatePaidAmount(btc, payout, { assetQuantity: "0.00060000" })).toThrow(
      "PAYOUT_BTC_RATE_REQUIRED",
    );
    expect(() =>
      validatePaidAmount(btc, payout, { assetQuantity: "0.00600000", btcUsdRate: "0" }),
    ).toThrow("PAYOUT_BTC_RATE_REQUIRED");
    expect(() =>
      validatePaidAmount(btc, payout, { assetQuantity: "0", btcUsdRate: "100000.00000000" }),
    ).toThrow("PAYOUT_ASSET_QUANTITY_MISMATCH");
    expect(() =>
      validatePaidAmount(
        btc,
        { trader_net_amount: null },
        { assetQuantity: "0.00060000", btcUsdRate: "100000.00000000" },
      ),
    ).toThrow("PAYOUT_INVALID_STATE");
    expect(paid("60.00000000", "0.0006", "100000")).toEqual({
      assetQuantity: "0.0006",
      btcUsdRate: "100000",
    });
  });

  it("the refusal reaches the client as a 409, like the other quantity mismatch", () => {
    let refusal: unknown;
    try {
      paid("60.00000000", "0.00600000", "100000.00000000");
    } catch (error: unknown) {
      refusal = error;
    }
    const mapped = publicException(refusal);
    expect(mapped.code).toBe(MISMATCH);
    expect(mapped.status).toBe(409);
    expect(mapped.status).toBe(publicException(new Error("PAYOUT_ASSET_QUANTITY_MISMATCH")).status);
  });

  it("is applied by both payout services on mark paid", () => {
    for (const file of [
      "drizzle-universal-payout-service.ts",
      "drizzle-competition-prize-payout-service.ts",
    ]) {
      const source = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
      expect(source, file).toContain(
        "validatePaidAmount(payoutRailOrRefuse(payout), payout, input)",
      );
    }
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
      wallet: "TJEh7TX8sNj5uq4hXKyYdTrnGmeeG48top",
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

/** P-09F: no firm wallet configured (the format and the static list still apply). */
const NO_FIRM_WALLETS = () => ({ BTC: null, TRON: null, ETHEREUM: null, BSC: null });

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
        () =>
          canonicalPayoutDestination(confirmPayoutDestination(destinationOf(row)), NO_FIRM_WALLETS),
        `${row.asset}/${row.network} ${row.wallet}`,
      ).toThrow(
        expect.objectContaining({ name: "PayoutDomainError", code: "PAYOUT_DESTINATION_INVALID" }),
      );
    }
  });

  it("keeps a valid wallet and returns the canonical network", () => {
    for (const row of VALID) {
      expect(
        canonicalPayoutDestination(confirmPayoutDestination(destinationOf(row)), NO_FIRM_WALLETS),
      ).toEqual({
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
        NO_FIRM_WALLETS,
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
      canonicalPayoutDestination(
        confirmPayoutDestination(destinationOf(MALFORMED[3]!)),
        NO_FIRM_WALLETS,
      );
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

/**
 * P-09F: addresses that pass the network's format check but that no trader can own. A payout to a
 * token contract, a burn or zero address, or the firm's own payout wallet loses the funds (or pays
 * the firm), so each is refused with the same PAYOUT_DESTINATION_INVALID as a malformed wallet.
 */
const NOT_A_TRADER_WALLET: readonly { asset: PayoutAsset; network: string; wallet: string }[] = [
  // The USDT token contracts (USDT_TOKENS), in the letter case a trader could paste.
  { asset: "USDT", network: "TRC20", wallet: "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t" },
  { asset: "USDT", network: "ERC20", wallet: "0xdac17f958d2ee523a2206206994597c13d831ec7" },
  { asset: "USDT", network: "ERC20", wallet: "0xdAC17F958D2ee523a2206206994597C13D831ec7" },
  { asset: "USDT", network: "BEP20", wallet: "0x55d398326f99059ff775485246999027b3197955" },
  { asset: "USDT", network: "BEP20", wallet: "0x55D398326F99059FF775485246999027B3197955" },
  // The other EVM chain's USDT contract is not a trader wallet either.
  { asset: "USDT", network: "BEP20", wallet: "0xdac17f958d2ee523a2206206994597c13d831ec7" },
  { asset: "USDT", network: "ERC20", wallet: "0x55d398326f99059ff775485246999027b3197955" },
  // Zero and burn addresses on each network.
  { asset: "BTC", network: "BTC", wallet: "1111111111111111111114oLvT2" },
  { asset: "BTC", network: "BTC", wallet: "1BitcoinEaterAddressDontSendf59kuE" },
  { asset: "USDT", network: "TRC20", wallet: "T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb" },
  { asset: "USDT", network: "TRC20", wallet: "TLsV52sRDL79HXGGm9yzwKibb6BeruhUzy" },
  { asset: "USDT", network: "ERC20", wallet: "0x0000000000000000000000000000000000000000" },
  { asset: "USDT", network: "ERC20", wallet: "0x000000000000000000000000000000000000dEaD" },
  { asset: "USDT", network: "BEP20", wallet: "0x0000000000000000000000000000000000000000" },
  { asset: "USDT", network: "BEP20", wallet: "0x000000000000000000000000000000000000dead" },
];

/** Ordinary, valid addresses standing in for the firm's configured payout wallets. */
const FIRM = {
  BTC: "3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy",
  TRON: "TJEh7TX8sNj5uq4hXKyYdTrnGmeeG48top",
  ETHEREUM: "0xfb6916095ca1df60bb79ce92ce3ea74c37c5d359",
  BSC: "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed",
} as const;
const FIRM_WALLETS = () => FIRM;

/** The firm wallets as a trader could type them: the bech32/EVM letter case may differ. */
const FIRM_AS_DESTINATION: readonly { asset: PayoutAsset; network: string; wallet: string }[] = [
  { asset: "BTC", network: "BITCOIN", wallet: FIRM.BTC },
  { asset: "USDT", network: "TRON", wallet: FIRM.TRON },
  { asset: "USDT", network: "ETHEREUM", wallet: "0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359" },
  { asset: "USDT", network: "BSC", wallet: FIRM.BSC.toLowerCase() },
  // One key controls an EVM address on both chains: the firm's Ethereum wallet is the firm's on BSC.
  { asset: "USDT", network: "BSC", wallet: FIRM.ETHEREUM },
  { asset: "USDT", network: "ETHEREUM", wallet: FIRM.BSC },
];

describe("P-09F a destination no trader can own is refused", () => {
  const refused: unknown = expect.objectContaining({
    name: "PayoutDomainError",
    code: "PAYOUT_DESTINATION_INVALID",
  });

  it("each fixture passes the network's format check today (the refusal is the new rule)", () => {
    for (const row of [...NOT_A_TRADER_WALLET, ...FIRM_AS_DESTINATION])
      expect(isValidPayoutWalletAddress(row.asset, row.network, row.wallet), row.wallet).toBe(true);
  });

  it("refuses every USDT token contract, on its own chain and on the other EVM chain", () => {
    for (const row of NOT_A_TRADER_WALLET.slice(0, 7))
      expect(
        () =>
          canonicalPayoutDestination(confirmPayoutDestination(destinationOf(row)), NO_FIRM_WALLETS),
        `${row.network} ${row.wallet}`,
      ).toThrow(refused);
  });

  it("refuses the zero and burn addresses of every network", () => {
    for (const row of NOT_A_TRADER_WALLET.slice(7))
      expect(
        () =>
          canonicalPayoutDestination(confirmPayoutDestination(destinationOf(row)), NO_FIRM_WALLETS),
        `${row.network} ${row.wallet}`,
      ).toThrow(refused);
  });

  it("refuses the firm's configured payout wallet of every chain, in any letter case", () => {
    for (const row of FIRM_AS_DESTINATION)
      expect(
        () =>
          canonicalPayoutDestination(confirmPayoutDestination(destinationOf(row)), FIRM_WALLETS),
        `${row.network} ${row.wallet}`,
      ).toThrow(refused);
  });

  it("still accepts every ordinary wallet when firm wallets are configured elsewhere", () => {
    const elsewhere = () => ({
      BTC: "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq",
      TRON: "TLsV52sRDL79HXGGm9yzwKibb6BeruhUzy",
      ETHEREUM: "0x000000000000000000000000000000000000dEaD",
      BSC: null,
    });
    for (const row of VALID.filter((valid) => valid.wallet !== VALID[2]!.wallet))
      expect(
        canonicalPayoutDestination(confirmPayoutDestination(destinationOf(row)), elsewhere).network,
        row.wallet,
      ).toBe(row.canonical);
  });

  it("reads the firm wallets only after the format and static checks pass", () => {
    const read = vi.fn(() => FIRM);
    expect(() =>
      canonicalPayoutDestination(confirmPayoutDestination(destinationOf(MALFORMED[0]!)), read),
    ).toThrow(refused);
    expect(() =>
      canonicalPayoutDestination(
        confirmPayoutDestination(destinationOf(NOT_A_TRADER_WALLET[0]!)),
        read,
      ),
    ).toThrow(refused);
    expect(read).not.toHaveBeenCalled();
  });

  it("each request service refuses a token contract and a firm wallet before any database access", async () => {
    for (const row of [NOT_A_TRADER_WALLET[0]!, FIRM_AS_DESTINATION[2]!]) {
      const destination = destinationOf(row);
      const universal = untouchedDatabase();
      await expect(
        (async () =>
          new DrizzleUniversalPayoutService(
            universal.database,
            protection,
            {} as never,
            {} as never,
            FIRM_WALLETS,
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
            FIRM_WALLETS,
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
        new AffiliateWithdrawalService(affiliate.database, protection, FIRM_WALLETS).request(
          "user-1",
          { amount: "100.00000000", destination, idempotencyKey: "withdrawal-key-0001" },
        ),
        `affiliate withdrawal ${row.wallet}`,
      ).rejects.toMatchObject({ code: "PAYOUT_DESTINATION_INVALID" });
      expect(affiliate.touched).toEqual([]);
    }
  });
});

describe("P-09F the production firm wallets come from the API configuration", () => {
  /** Four distinct, valid wallets so a chain read into the wrong slot is visible. */
  const chains = {
    BTC: { firmWallet: "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq" },
    TRON: { firmWallet: "TJEh7TX8sNj5uq4hXKyYdTrnGmeeG48top" },
    ETHEREUM: { firmWallet: "0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359" },
    BSC: { firmWallet: "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed" },
  };
  const fakeConfig = () => ({ payoutReconciliation: { chains } }) as never;

  it("maps each chain's PAYOUT_FIRM_WALLET_* to that chain and loads the configuration once", () => {
    const load = vi.fn(fakeConfig);
    const firmWallets = configuredPayoutFirmWallets(load);
    expect(load).not.toHaveBeenCalled();
    expect(firmWallets()).toEqual({
      BTC: chains.BTC.firmWallet,
      TRON: chains.TRON.firmWallet,
      ETHEREUM: chains.ETHEREUM.firmWallet,
      BSC: chains.BSC.firmWallet,
    });
    firmWallets();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("refuses each configured firm wallet as a destination through the production reader", () => {
    const firmWallets = configuredPayoutFirmWallets(fakeConfig);
    for (const [asset, network, wallet] of [
      ["BTC", "BTC", chains.BTC.firmWallet],
      ["USDT", "TRC20", chains.TRON.firmWallet],
      ["USDT", "ERC20", chains.ETHEREUM.firmWallet],
      ["USDT", "BEP20", chains.BSC.firmWallet],
    ] as const)
      expect(
        () =>
          canonicalPayoutDestination(
            confirmPayoutDestination(destinationOf({ asset, network, wallet })),
            firmWallets,
          ),
        `${network} ${wallet}`,
      ).toThrow(expect.objectContaining({ code: "PAYOUT_DESTINATION_INVALID" }) as unknown);
  });

  it("fails closed: a configuration that cannot be loaded refuses the destination, never accepts it", () => {
    const firmWallets = configuredPayoutFirmWallets(() => {
      throw new Error("CONFIGURATION_UNAVAILABLE");
    });
    expect(() =>
      canonicalPayoutDestination(confirmPayoutDestination(destinationOf(VALID[0]!)), firmWallets),
    ).toThrow("CONFIGURATION_UNAVAILABLE");
  });
});
