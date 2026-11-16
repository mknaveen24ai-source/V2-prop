import "reflect-metadata";
import { loadApiConfig, type ApiConfig } from "@propfirm/config/server";
import { describe, expect, it, vi } from "vitest";
import { PayoutsModule } from "../payouts.module.js";
import { tronAddressToHex } from "./chain/addresses.js";
import {
  PAYOUT_FIRM_WALLET_KEYS,
  PayoutFirmWalletConfigurationError,
  PayoutFirmWalletStartupCheck,
  findPayoutFirmWalletProblems,
} from "./payout-firm-wallet-startup-check.js";

vi.mock("@propfirm/config/server", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadApiConfig: vi.fn(),
}));

// P-06: in production the chain verifier must always test the sender. A firm wallet that is
// missing or not an address of its chain refuses API start, instead of skipping the sender test
// (missing) or failing every verification later (wrong format).

/**
 * Valid-format test addresses that are neither a real firm wallet nor on the placeholder list:
 * the BIP-173 bech32 test vector and the 0x…beef account (Tron: the same 20 bytes).
 */
const VALID = {
  BTC: "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4",
  TRON: "T9yD14Nj9j7xAB4dbGeiX9h8upPPuQyPkv",
  ETHEREUM: "0x000000000000000000000000000000000000bEEF",
  BSC: "0x000000000000000000000000000000000000bEEF",
} as const;

/** Known non-wallets (rehearsal placeholders and zero addresses), refused in production. */
const PLACEHOLDERS = [
  ["BTC", "1111111111111111111114oLvT2"],
  ["BTC", "  1111111111111111111114oLvT2  "],
  ["TRON", "T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb"],
  ["ETHEREUM", "0x000000000000000000000000000000000000dEaD"],
  ["ETHEREUM", "0x000000000000000000000000000000000000DEAD"],
  ["ETHEREUM", "0x0000000000000000000000000000000000000000"],
  ["BSC", "0x000000000000000000000000000000000000dead"],
  ["BSC", "0x0000000000000000000000000000000000000000"],
] as const;

type Chain = keyof typeof VALID;
type Wallets = Record<Chain, string | null>;

function configFor(
  appEnv: ApiConfig["appEnv"],
  wallets: Wallets,
): Pick<ApiConfig, "appEnv" | "payoutReconciliation"> {
  const chain = (firmWallet: string | null) => ({
    baseUrl: "https://chain.example.test",
    apiKey: null,
    confirmations: 1,
    firmWallet,
  });
  return {
    appEnv,
    payoutReconciliation: {
      batchSize: 10,
      graceSeconds: 86_400,
      baseBackoffSeconds: 60,
      maxBackoffSeconds: 3_600,
      requestTimeoutMilliseconds: 8_000,
      chains: {
        BTC: chain(wallets.BTC),
        TRON: chain(wallets.TRON),
        ETHEREUM: chain(wallets.ETHEREUM),
        BSC: chain(wallets.BSC),
      },
    },
  };
}

function bootError(config: Pick<ApiConfig, "appEnv" | "payoutReconciliation">): unknown {
  try {
    new PayoutFirmWalletStartupCheck(config).onApplicationBootstrap();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe("P-06 payout firm wallet start-up check", () => {
  it("names one environment key per payout rail chain", () => {
    expect(PAYOUT_FIRM_WALLET_KEYS).toEqual({
      BTC: "PAYOUT_FIRM_WALLET_BTC",
      TRON: "PAYOUT_FIRM_WALLET_TRON",
      ETHEREUM: "PAYOUT_FIRM_WALLET_ETHEREUM",
      BSC: "PAYOUT_FIRM_WALLET_BSC",
    });
  });

  it("starts production when every rail has a valid firm wallet of its own chain", () => {
    expect(bootError(configFor("production", VALID))).toBeUndefined();
    expect(
      bootError(
        configFor("production", {
          BTC: "31h1vYVSYuKP6AhS86fbRdMw9XHieotbST",
          TRON: VALID.TRON,
          ETHEREUM: "0x000000000000000000000000000000000000BEEF",
          BSC: VALID.BSC,
        }),
      ),
    ).toBeUndefined();
  });

  it.each(Object.keys(VALID) as Chain[])(
    "refuses production when the %s firm wallet is missing",
    (chain) => {
      const error = bootError(configFor("production", { ...VALID, [chain]: null }));
      expect(error).toBeInstanceOf(PayoutFirmWalletConfigurationError);
      expect((error as PayoutFirmWalletConfigurationError).missing).toEqual([
        PAYOUT_FIRM_WALLET_KEYS[chain],
      ]);
      expect((error as PayoutFirmWalletConfigurationError).invalid).toEqual([]);
      expect((error as PayoutFirmWalletConfigurationError).placeholder).toEqual([]);
      expect((error as Error).message).toBe(
        `PAYOUT_FIRM_WALLET_CHECK_FAILED: missing ${PAYOUT_FIRM_WALLET_KEYS[chain]}`,
      );
    },
  );

  it.each([
    ["BTC", "not-a-bitcoin-address"],
    ["BTC", VALID.TRON],
    ["BTC", "bc1QW508D6QEJXTDG4Y5R3ZARVARY0C5XW7KV8f3t4"],
    ["TRON", VALID.ETHEREUM],
    ["TRON", "T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwc"],
    ["ETHEREUM", VALID.TRON],
    ["ETHEREUM", "0x000000000000000000000000000000000000dEa"],
    ["BSC", VALID.BTC],
  ] as const)("refuses production when the %s firm wallet is %s", (chain, address) => {
    const error = bootError(configFor("production", { ...VALID, [chain]: address }));
    expect(error).toBeInstanceOf(PayoutFirmWalletConfigurationError);
    const configurationError = error as PayoutFirmWalletConfigurationError;
    expect(configurationError.invalid).toEqual([PAYOUT_FIRM_WALLET_KEYS[chain]]);
    expect(configurationError.missing).toEqual([]);
    expect(configurationError.placeholder).toEqual([]);
    expect(configurationError.message).toBe(
      `PAYOUT_FIRM_WALLET_CHECK_FAILED: invalid ${PAYOUT_FIRM_WALLET_KEYS[chain]}`,
    );
    // Key names only: the error never carries an address.
    expect(configurationError.message).not.toContain(address);
    expect(JSON.stringify(configurationError)).not.toContain(address);
  });

  it("confirms the Tron zero address is Base58Check of 0x41 and 20 zero bytes", () => {
    expect(tronAddressToHex("T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb")).toBe("00".repeat(20));
  });

  it.each(PLACEHOLDERS)(
    "refuses production when the %s firm wallet is the placeholder %s",
    (chain, address) => {
      const error = bootError(configFor("production", { ...VALID, [chain]: address }));
      expect(error).toBeInstanceOf(PayoutFirmWalletConfigurationError);
      const configurationError = error as PayoutFirmWalletConfigurationError;
      expect(configurationError.placeholder).toEqual([PAYOUT_FIRM_WALLET_KEYS[chain]]);
      expect(configurationError.missing).toEqual([]);
      expect(configurationError.invalid).toEqual([]);
      expect(configurationError.message).toBe(
        `PAYOUT_FIRM_WALLET_CHECK_FAILED: placeholder ${PAYOUT_FIRM_WALLET_KEYS[chain]}`,
      );
      // Key names only: the error never carries an address.
      expect(configurationError.message).not.toContain(address.trim());
      expect(JSON.stringify(configurationError)).not.toContain(address.trim());
    },
  );

  it("reports every missing, invalid and placeholder key at once, in rail order", () => {
    const error = bootError(
      configFor("production", {
        BTC: null,
        TRON: "bad",
        ETHEREUM: "0x0000000000000000000000000000000000000000",
        BSC: null,
      }),
    ) as PayoutFirmWalletConfigurationError;
    expect(error.missing).toEqual(["PAYOUT_FIRM_WALLET_BTC", "PAYOUT_FIRM_WALLET_BSC"]);
    expect(error.invalid).toEqual(["PAYOUT_FIRM_WALLET_TRON"]);
    expect(error.placeholder).toEqual(["PAYOUT_FIRM_WALLET_ETHEREUM"]);
    expect(error.message).toBe(
      "PAYOUT_FIRM_WALLET_CHECK_FAILED: missing PAYOUT_FIRM_WALLET_BTC, PAYOUT_FIRM_WALLET_BSC; invalid PAYOUT_FIRM_WALLET_TRON; placeholder PAYOUT_FIRM_WALLET_ETHEREUM",
    );
  });

  it.each(["local", "test", "staging"] as const)(
    "leaves %s unchanged: missing or malformed firm wallets do not block start",
    (appEnv) => {
      const none = { BTC: null, TRON: null, ETHEREUM: null, BSC: null };
      expect(bootError(configFor(appEnv, none))).toBeUndefined();
      expect(bootError(configFor(appEnv, { ...VALID, TRON: "bad" }))).toBeUndefined();
      // The staging rehearsal (deploy/rehearsal/fill-env.mjs) runs on the placeholders.
      const rehearsal = {
        BTC: "1111111111111111111114oLvT2",
        TRON: "T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb",
        ETHEREUM: "0x000000000000000000000000000000000000dEaD",
        BSC: "0x000000000000000000000000000000000000dEaD",
      };
      expect(bootError(configFor(appEnv, rehearsal))).toBeUndefined();
      expect(findPayoutFirmWalletProblems(configFor(appEnv, none))).toEqual({
        missing: [],
        invalid: [],
        placeholder: [],
      });
    },
  );

  it("is registered in PayoutsModule and checks the loaded API config at start", () => {
    const providers = Reflect.getMetadata("providers", PayoutsModule) as unknown[];
    const entry = providers.find(
      (provider): provider is { provide: unknown; useFactory: () => unknown } =>
        typeof provider === "object" &&
        provider !== null &&
        (provider as { provide?: unknown }).provide === PayoutFirmWalletStartupCheck,
    );
    expect(entry).toBeDefined();
    vi.mocked(loadApiConfig).mockReturnValue(
      configFor("production", { ...VALID, BSC: null }) as ApiConfig,
    );
    const check = entry!.useFactory() as PayoutFirmWalletStartupCheck;
    expect(check).toBeInstanceOf(PayoutFirmWalletStartupCheck);
    expect(() => check.onApplicationBootstrap()).toThrow(
      "PAYOUT_FIRM_WALLET_CHECK_FAILED: missing PAYOUT_FIRM_WALLET_BSC",
    );
  });
});
