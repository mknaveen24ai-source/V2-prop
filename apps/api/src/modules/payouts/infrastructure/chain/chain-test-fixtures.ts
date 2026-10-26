import { createHash } from "node:crypto";
import type { ChainLookup, ObservedTransfer } from "./chain-types.js";
import { USDT_TOKENS } from "../../domain/payout-rail.js";
import { tronAddressToHex } from "./addresses.js";

/** Test-only builders (never imported by production code): addresses and chain observations. */
const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function base58CheckEncode(payload: Buffer): string {
  const checksum = createHash("sha256")
    .update(createHash("sha256").update(payload).digest())
    .digest();
  const bytes = Buffer.concat([payload, checksum.subarray(0, 4)]);
  let number = BigInt(`0x${bytes.toString("hex")}`);
  let out = "";
  while (number > 0n) {
    out = ALPHABET[Number(number % 58n)] + out;
    number /= 58n;
  }
  for (const byte of bytes) {
    if (byte !== 0) break;
    out = `1${out}`;
  }
  return out;
}

const digest = (seed: string) => createHash("sha256").update(seed).digest();

/** A syntactically valid Tron address (T…) derived from a seed. */
export function tronAddress(seed: string): string {
  return base58CheckEncode(Buffer.concat([Buffer.from([0x41]), digest(seed).subarray(0, 20)]));
}

export function evmAddress(seed: string): string {
  return `0x${digest(seed).subarray(0, 20).toString("hex")}`;
}

export const BTC_ADDRESS = "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq";
export const OTHER_BTC_ADDRESS = "1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2";

export const TRON_USDT_HEX = tronAddressToHex(USDT_TOKENS.TRON.contract) ?? "";
export const ETHEREUM_USDT = USDT_TOKENS.ETHEREUM.contract;
export const BSC_USDT = USDT_TOKENS.BSC.contract;

/** Tron logs and EVM receipts report addresses in different shapes; the adapters normalise both. */
export function tronTransfer(input: {
  recipient: string;
  amountUnits: bigint;
  sender?: string;
  contract?: string;
}): ObservedTransfer {
  return {
    tokenContract: input.contract ?? TRON_USDT_HEX,
    sender: tronAddressToHex(input.sender ?? tronAddress("firm")),
    recipient: tronAddressToHex(input.recipient) ?? "",
    amountUnits: input.amountUnits,
  };
}

export function evmTransfer(input: {
  recipient: string;
  amountUnits: bigint;
  contract: string;
  sender?: string;
}): ObservedTransfer {
  return {
    tokenContract: input.contract.toLowerCase(),
    sender: (input.sender ?? evmAddress("firm")).toLowerCase(),
    recipient: input.recipient.toLowerCase(),
    amountUnits: input.amountUnits,
  };
}

export function foundLookup(
  transfers: readonly ObservedTransfer[],
  overrides: Partial<Extract<ChainLookup, { found: true }>> = {},
): ChainLookup {
  return {
    found: true,
    succeeded: true,
    confirmations: 100,
    blockHeight: 1000,
    blockTime: new Date("2026-09-16T10:00:00.000Z"),
    transfers,
    inputAddresses: [],
    ...overrides,
  };
}
