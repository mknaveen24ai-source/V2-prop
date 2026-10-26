import { describe, expect, it } from "vitest";
import { PAYOUT_RAILS } from "../../domain/payout-rail.js";
import { normalizeChainAddress, tronAddressToHex, unitsToDecimalString } from "./addresses.js";
import {
  BSC_USDT,
  BTC_ADDRESS,
  ETHEREUM_USDT,
  OTHER_BTC_ADDRESS,
  TRON_USDT_HEX,
  evmAddress,
  evmTransfer,
  foundLookup,
  tronAddress,
  tronTransfer,
} from "./chain-test-fixtures.js";
import {
  ChainVerificationConfigurationError,
  NOT_BEFORE_TOLERANCE_MILLISECONDS,
  evaluateChainTransfer,
} from "./chain-verifier.js";

/** The payout's approval; the default fixture lookup is a block produced one hour later. */
const APPROVED_AT = new Date("2026-09-16T09:00:00.000Z");
const tronRecipient = tronAddress("trader");
const evmRecipient = evmAddress("trader");

describe("addresses", () => {
  it("validates the Tron USDT contract constant by its Base58Check checksum", () => {
    expect(tronAddressToHex("TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t")).toBe(
      "a614f803b6fd780986a42c78ec9c7f77e6ded13c",
    );
    expect(TRON_USDT_HEX).toBe("a614f803b6fd780986a42c78ec9c7f77e6ded13c");
    // One changed character breaks the checksum.
    expect(tronAddressToHex("TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6u")).toBeNull();
    expect(tronAddressToHex("not an address")).toBeNull();
  });

  it("normalises per chain and refuses what is not an address", () => {
    expect(
      normalizeChainAddress("ETHEREUM", ` ${evmRecipient.toUpperCase().replace("0X", "0x")} `),
    ).toBe(evmRecipient);
    expect(normalizeChainAddress("BSC", "0x12")).toBeNull();
    expect(normalizeChainAddress("TRON", tronRecipient)).toBe(tronAddressToHex(tronRecipient));
    expect(normalizeChainAddress("BTC", BTC_ADDRESS.toUpperCase())).toBe(BTC_ADDRESS);
    expect(normalizeChainAddress("BTC", OTHER_BTC_ADDRESS)).toBe(OTHER_BTC_ADDRESS);
    expect(normalizeChainAddress("BTC", "1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN3")).toBeNull();
    expect(normalizeChainAddress("BTC", "bc1QAR0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq")).toBeNull();
  });

  it("scales integer units exactly", () => {
    expect(unitsToDecimalString(60_000_000n, 6)).toBe("60");
    expect(unitsToDecimalString(60_500_000n, 6)).toBe("60.5");
    expect(unitsToDecimalString(1n, 6)).toBe("0.000001");
    expect(unitsToDecimalString(60_000_000_000_000_000_000n, 18)).toBe("60");
    expect(unitsToDecimalString(60_000_000_000_000_000_001n, 18)).toBe("60.000000000000000001");
    expect(unitsToDecimalString(150_000_000n, 8)).toBe("1.5");
  });
});

describe("P-02 evaluateChainTransfer", () => {
  const base = { requiredConfirmations: 20, firmWallet: null, notBefore: APPROVED_AT } as const;

  it("matches a TRC20 USDT transfer to the exact recipient and amount", () => {
    const verdict = evaluateChainTransfer(
      {
        ...base,
        rail: PAYOUT_RAILS.TRON_TRC20,
        destination: tronRecipient,
        quantity: "60.00000000",
      },
      foundLookup([tronTransfer({ recipient: tronRecipient, amountUnits: 60_000_000n })]),
    );
    expect(verdict).toMatchObject({ outcome: "MATCHED", reason: null });
    expect(verdict.evidence).toMatchObject({
      tokenMatched: true,
      recipientMatched: true,
      amountMatched: true,
      senderMatched: null,
      confirmations: 100,
    });
    // Evidence is storable: no address of either party.
    expect(JSON.stringify(verdict.evidence)).not.toContain(tronRecipient);
  });

  it("matches an ERC20 transfer (6 decimals) and a BEP20 transfer (18 decimals)", () => {
    expect(
      evaluateChainTransfer(
        {
          ...base,
          rail: PAYOUT_RAILS.ETHEREUM_ERC20,
          destination: evmRecipient,
          quantity: "60.50000000",
        },
        foundLookup([
          evmTransfer({
            recipient: evmRecipient,
            amountUnits: 60_500_000n,
            contract: ETHEREUM_USDT,
          }),
        ]),
      ).outcome,
    ).toBe("MATCHED");
    const bsc = {
      ...base,
      rail: PAYOUT_RAILS.BSC_BEP20,
      destination: evmRecipient.toUpperCase().replace("0X", "0x"),
      quantity: "60.00000000",
    };
    expect(
      evaluateChainTransfer(
        bsc,
        foundLookup([
          evmTransfer({
            recipient: evmRecipient,
            amountUnits: 60_000_000_000_000_000_000n,
            contract: BSC_USDT,
          }),
        ]),
      ).outcome,
    ).toBe("MATCHED");
    // 6-decimal scaling applied to an 18-decimal token would be 60 trillion: it must not match.
    expect(
      evaluateChainTransfer(
        bsc,
        foundLookup([
          evmTransfer({ recipient: evmRecipient, amountUnits: 60_000_000n, contract: BSC_USDT }),
        ]),
      ),
    ).toMatchObject({ outcome: "MISMATCH", reason: "AMOUNT_MISMATCH" });
    // A BSC amount with a sub-1e-8 remainder is not the recorded 8-place quantity.
    expect(
      evaluateChainTransfer(
        bsc,
        foundLookup([
          evmTransfer({
            recipient: evmRecipient,
            amountUnits: 60_000_000_000_000_000_001n,
            contract: BSC_USDT,
          }),
        ]),
      ).reason,
    ).toBe("AMOUNT_MISMATCH");
  });

  it("matches a Bitcoin output and checks the exact satoshi amount", () => {
    const rail = PAYOUT_RAILS.BITCOIN_MAINNET;
    const output = {
      tokenContract: null,
      sender: null,
      recipient: BTC_ADDRESS,
      amountUnits: 150_000n,
    };
    expect(
      evaluateChainTransfer(
        {
          ...base,
          requiredConfirmations: 2,
          rail,
          destination: BTC_ADDRESS,
          quantity: "0.00150000",
        },
        foundLookup([output, { ...output, recipient: OTHER_BTC_ADDRESS, amountUnits: 9n }]),
      ).outcome,
    ).toBe("MATCHED");
    expect(
      evaluateChainTransfer(
        { ...base, rail, destination: BTC_ADDRESS, quantity: "0.00150001" },
        foundLookup([output]),
      ),
    ).toMatchObject({
      outcome: "MISMATCH",
      reason: "AMOUNT_MISMATCH",
      evidence: { observedQuantities: ["0.0015"] },
    });
  });

  it.each([
    ["wrong amount", 59_999_999n, undefined, "AMOUNT_MISMATCH"],
    [
      "wrong token contract",
      60_000_000n,
      "41deadbeef".padEnd(40, "0").slice(0, 40),
      "TOKEN_CONTRACT_MISMATCH",
    ],
  ])("refuses a TRC20 transfer with a %s", (_label, amountUnits, contract, reason) => {
    expect(
      evaluateChainTransfer(
        {
          ...base,
          rail: PAYOUT_RAILS.TRON_TRC20,
          destination: tronRecipient,
          quantity: "60.00000000",
        },
        foundLookup([
          tronTransfer({
            recipient: tronRecipient,
            amountUnits,
            ...(contract === undefined ? {} : { contract }),
          }),
        ]),
      ),
    ).toMatchObject({ outcome: "MISMATCH", reason });
  });

  it("refuses a transfer to another recipient, even for the right amount", () => {
    expect(
      evaluateChainTransfer(
        {
          ...base,
          rail: PAYOUT_RAILS.TRON_TRC20,
          destination: tronRecipient,
          quantity: "60.00000000",
        },
        foundLookup([
          tronTransfer({ recipient: tronAddress("someone else"), amountUnits: 60_000_000n }),
        ]),
      ),
    ).toMatchObject({ outcome: "MISMATCH", reason: "RECIPIENT_MISMATCH" });
  });

  it("refuses a failed transaction and a transaction with no transfer of the token", () => {
    const expectation = {
      ...base,
      rail: PAYOUT_RAILS.ETHEREUM_ERC20,
      destination: evmRecipient,
      quantity: "60.00000000",
    };
    expect(
      evaluateChainTransfer(
        expectation,
        foundLookup(
          [
            evmTransfer({
              recipient: evmRecipient,
              amountUnits: 60_000_000n,
              contract: ETHEREUM_USDT,
            }),
          ],
          { succeeded: false },
        ),
      ),
    ).toMatchObject({ outcome: "MISMATCH", reason: "TX_FAILED" });
    expect(evaluateChainTransfer(expectation, foundLookup([]))).toMatchObject({
      outcome: "MISMATCH",
      reason: "TOKEN_CONTRACT_MISMATCH",
    });
    // A transfer of the same amount from a look-alike token contract is the wrong token.
    expect(
      evaluateChainTransfer(
        expectation,
        foundLookup([
          evmTransfer({ recipient: evmRecipient, amountUnits: 60_000_000n, contract: BSC_USDT }),
        ]),
      ),
    ).toMatchObject({ outcome: "MISMATCH", reason: "TOKEN_CONTRACT_MISMATCH" });
  });

  it("stays pending when the transaction is unknown or not confirmed enough", () => {
    const expectation = {
      ...base,
      rail: PAYOUT_RAILS.TRON_TRC20,
      destination: tronRecipient,
      quantity: "60.00000000",
    };
    expect(evaluateChainTransfer(expectation, { found: false })).toMatchObject({
      outcome: "PENDING",
      evidence: { found: false },
    });
    expect(
      evaluateChainTransfer(
        expectation,
        foundLookup([tronTransfer({ recipient: tronRecipient, amountUnits: 60_000_000n })], {
          confirmations: 19,
        }),
      ),
    ).toMatchObject({ outcome: "PENDING", reason: "UNCONFIRMED", evidence: { confirmations: 19 } });
  });

  it("treats a destination that is no address for the chain as a mismatch", () => {
    expect(
      evaluateChainTransfer(
        {
          ...base,
          rail: PAYOUT_RAILS.TRON_TRC20,
          destination: "TWallet_Universal_123",
          quantity: "60.00000000",
        },
        { found: false },
      ),
    ).toMatchObject({ outcome: "MISMATCH", reason: "DESTINATION_UNPARSEABLE" });
  });

  it("review M-2: a transaction older than the payout's approval is a mismatch, whatever else matches", () => {
    const expectation = {
      ...base,
      rail: PAYOUT_RAILS.TRON_TRC20,
      destination: tronRecipient,
      quantity: "60.00000000",
    };
    const transfers = [tronTransfer({ recipient: tronRecipient, amountUnits: 60_000_000n })];
    const old = evaluateChainTransfer(
      expectation,
      foundLookup(transfers, { blockTime: new Date("2026-09-10T09:00:00.000Z") }),
    );
    expect(old).toMatchObject({ outcome: "MISMATCH", reason: "TX_PREDATES_PAYOUT" });
    expect(old.evidence).toMatchObject({
      blockTime: "2026-09-10T09:00:00.000Z",
      notBefore: APPROVED_AT.toISOString(),
    });
    // Block timestamps can trail real time (Bitcoin by up to two hours): inside that slack it matches.
    expect(
      evaluateChainTransfer(
        expectation,
        foundLookup(transfers, {
          blockTime: new Date(APPROVED_AT.getTime() - NOT_BEFORE_TOLERANCE_MILLISECONDS + 1_000),
        }),
      ).outcome,
    ).toBe("MATCHED");
    expect(
      evaluateChainTransfer(
        expectation,
        foundLookup(transfers, {
          blockTime: new Date(APPROVED_AT.getTime() - NOT_BEFORE_TOLERANCE_MILLISECONDS - 1_000),
        }),
      ).reason,
    ).toBe("TX_PREDATES_PAYOUT");
    // Unconfirmed: no block time yet, so it waits instead of being judged.
    expect(
      evaluateChainTransfer(
        expectation,
        foundLookup(transfers, { blockTime: null, confirmations: 0, blockHeight: null }),
      ),
    ).toMatchObject({ outcome: "PENDING", reason: "UNCONFIRMED" });
  });

  it("pins the sender to the configured firm wallet when one is set", () => {
    const firm = tronAddress("firm");
    const expectation = {
      requiredConfirmations: 20,
      rail: PAYOUT_RAILS.TRON_TRC20,
      destination: tronRecipient,
      quantity: "60.00000000",
      firmWallet: firm,
      notBefore: APPROVED_AT,
    };
    expect(
      evaluateChainTransfer(
        expectation,
        foundLookup([
          tronTransfer({ recipient: tronRecipient, amountUnits: 60_000_000n, sender: firm }),
        ]),
      ),
    ).toMatchObject({ outcome: "MATCHED", evidence: { senderMatched: true } });
    expect(
      evaluateChainTransfer(
        expectation,
        foundLookup([
          tronTransfer({
            recipient: tronRecipient,
            amountUnits: 60_000_000n,
            sender: tronAddress("hot"),
          }),
        ]),
      ),
    ).toMatchObject({ outcome: "MISMATCH", reason: "SENDER_NOT_FIRM_WALLET" });
    const bitcoin = {
      requiredConfirmations: 2,
      rail: PAYOUT_RAILS.BITCOIN_MAINNET,
      destination: BTC_ADDRESS,
      quantity: "0.00150000",
      firmWallet: OTHER_BTC_ADDRESS,
      notBefore: APPROVED_AT,
    };
    const output = {
      tokenContract: null,
      sender: null,
      recipient: BTC_ADDRESS,
      amountUnits: 150_000n,
    };
    expect(
      evaluateChainTransfer(bitcoin, foundLookup([output], { inputAddresses: [OTHER_BTC_ADDRESS] }))
        .outcome,
    ).toBe("MATCHED");
    expect(
      evaluateChainTransfer(bitcoin, foundLookup([output], { inputAddresses: [BTC_ADDRESS] }))
        .reason,
    ).toBe("SENDER_NOT_FIRM_WALLET");
    expect(() =>
      evaluateChainTransfer(
        { ...expectation, firmWallet: "not a wallet" },
        foundLookup([tronTransfer({ recipient: tronRecipient, amountUnits: 60_000_000n })]),
      ),
    ).toThrow(ChainVerificationConfigurationError);
  });
});
