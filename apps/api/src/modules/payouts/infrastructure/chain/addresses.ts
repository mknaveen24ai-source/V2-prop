import { createHash } from "node:crypto";
import type { PayoutChain } from "../../domain/payout-rail.js";

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function decodeBase58(value: string): Buffer | null {
  if (value.length === 0) return null;
  let number = 0n;
  for (const char of value) {
    const digit = BASE58_ALPHABET.indexOf(char);
    if (digit < 0) return null;
    number = number * 58n + BigInt(digit);
  }
  let hex = number.toString(16);
  if (hex.length % 2 === 1) hex = `0${hex}`;
  const body = number === 0n ? Buffer.alloc(0) : Buffer.from(hex, "hex");
  let leadingZeros = 0;
  while (value[leadingZeros] === "1") leadingZeros += 1;
  return Buffer.concat([Buffer.alloc(leadingZeros), body]);
}

/** Base58Check payload (version byte included) or null when the checksum or alphabet is wrong. */
export function decodeBase58Check(value: string): Buffer | null {
  const decoded = decodeBase58(value);
  if (decoded === null || decoded.length < 5) return null;
  const payload = decoded.subarray(0, decoded.length - 4);
  const checksum = decoded.subarray(decoded.length - 4);
  const expected = createHash("sha256")
    .update(createHash("sha256").update(payload).digest())
    .digest();
  return checksum.equals(expected.subarray(0, 4)) ? payload : null;
}

/** Tron address (T…, Base58Check of 0x41 + 20 bytes) to its 20-byte hex, or null. */
export function tronAddressToHex(address: string): string | null {
  const payload = decodeBase58Check(address.trim());
  if (payload === null || payload.length !== 21 || payload[0] !== 0x41) return null;
  return payload.subarray(1).toString("hex");
}

const EVM_ADDRESS = /^0x[0-9a-f]{40}$/i;
const BTC_BECH32 = /^bc1[0-9a-z]{6,87}$/i;

/**
 * One comparable form per chain, or null when the text is not a valid address for it:
 * EVM lower-case 0x + 40 hex (EIP-55 mixed-case checksums are not verified: that needs Keccak-256,
 * which node:crypto does not provide); Tron the 20-byte hex after Base58Check validation; Bitcoin
 * lower-case bech32 (checksum not verified, the chain lookup is an exact string match anyway) or a
 * Base58Check P2PKH/P2SH address.
 */
export function normalizeChainAddress(chain: PayoutChain, address: string): string | null {
  const trimmed = address.trim();
  if (chain === "ETHEREUM" || chain === "BSC")
    return EVM_ADDRESS.test(trimmed) ? trimmed.toLowerCase() : null;
  if (chain === "TRON") return tronAddressToHex(trimmed);
  if (BTC_BECH32.test(trimmed)) {
    const mixed = trimmed !== trimmed.toLowerCase() && trimmed !== trimmed.toUpperCase();
    return mixed ? null : trimmed.toLowerCase();
  }
  const payload = decodeBase58Check(trimmed);
  if (payload === null || payload.length !== 21 || (payload[0] !== 0x00 && payload[0] !== 0x05))
    return null;
  return trimmed;
}

/** Exact decimal string for an integer amount in a unit with `decimals` places (no rounding). */
export function unitsToDecimalString(units: bigint, decimals: number): string {
  const negative = units < 0n;
  const digits = (negative ? -units : units).toString().padStart(decimals + 1, "0");
  const whole = digits.slice(0, digits.length - decimals);
  const fraction = digits.slice(digits.length - decimals).replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}${fraction === "" ? "" : `.${fraction}`}`;
}
