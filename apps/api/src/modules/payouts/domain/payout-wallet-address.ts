/**
 * P-09: payout wallet address validation per network. Pure rules, no I/O, no new dependency.
 * Rails come from payout-rail.ts (D-05): Bitcoin mainnet, Tron TRC20, Ethereum ERC20, BSC BEP20.
 *  - Bitcoin: base58check P2PKH (0x00) or P2SH (0x05), bech32 v0 (20 or 32 byte program) or
 *    bech32m v1 (32 byte program). Mainnet "bc" prefix only; mixed case is refused.
 *  - Tron: base58check, 25 bytes, version byte 0x41 (always 34 characters starting with "T").
 *  - Ethereum and BSC: 0x plus 40 hex. All-lower or all-upper hex is accepted; mixed case must be
 *    a valid EIP-55 checksum (own Keccak-256 below, node:crypto only offers SHA3-256).
 * An address is never trimmed here: surrounding or inner whitespace makes it invalid.
 */
import { createHash } from "node:crypto";
import {
  PAYOUT_NON_DESTINATION_ADDRESSES,
  resolvePayoutRail,
  type PayoutChain,
} from "./payout-rail.js";

const MASK = (1n << 64n) - 1n;
const ROUND_CONSTANTS: readonly bigint[] = [
  0x0000000000000001n,
  0x0000000000008082n,
  0x800000000000808an,
  0x8000000080008000n,
  0x000000000000808bn,
  0x0000000080000001n,
  0x8000000080008081n,
  0x8000000000008009n,
  0x000000000000008an,
  0x0000000000000088n,
  0x0000000080008009n,
  0x000000008000000an,
  0x000000008000808bn,
  0x800000000000008bn,
  0x8000000000008089n,
  0x8000000000008003n,
  0x8000000000008002n,
  0x8000000000000080n,
  0x000000000000800an,
  0x800000008000000an,
  0x8000000080008081n,
  0x8000000000008080n,
  0x0000000080000001n,
  0x8000000080008008n,
];
const ROTATIONS: readonly number[] = [
  1, 3, 6, 10, 15, 21, 28, 36, 45, 55, 2, 14, 27, 41, 56, 8, 25, 43, 62, 18, 39, 61, 20, 44,
];
const PI_LANES: readonly number[] = [
  10, 7, 11, 17, 18, 3, 5, 16, 8, 21, 24, 4, 15, 23, 19, 13, 12, 2, 20, 14, 22, 9, 6, 1,
];

function rotl(value: bigint, bits: number): bigint {
  const n = BigInt(bits);
  return ((value << n) | (value >> (64n - n))) & MASK;
}

function keccakF(state: bigint[]): void {
  for (const rc of ROUND_CONSTANTS) {
    const c: bigint[] = [];
    for (let x = 0; x < 5; x++) {
      c.push(state[x]! ^ state[x + 5]! ^ state[x + 10]! ^ state[x + 15]! ^ state[x + 20]!);
    }
    for (let x = 0; x < 5; x++) {
      const d = c[(x + 4) % 5]! ^ rotl(c[(x + 1) % 5]!, 1);
      for (let y = 0; y < 25; y += 5) state[y + x] = state[y + x]! ^ d;
    }
    let current = state[1]!;
    for (let i = 0; i < 24; i++) {
      const lane = PI_LANES[i]!;
      const next = state[lane]!;
      state[lane] = rotl(current, ROTATIONS[i]!);
      current = next;
    }
    for (let y = 0; y < 25; y += 5) {
      const row = state.slice(y, y + 5);
      for (let x = 0; x < 5; x++) {
        state[y + x] = row[x]! ^ (~row[(x + 1) % 5]! & MASK & row[(x + 2) % 5]!);
      }
    }
    state[0] = state[0]! ^ rc;
  }
}

/** Keccak-256 (original padding 0x01, as Ethereum uses) as lower-case hex. */
export function keccak256Hex(input: Uint8Array): string {
  const rate = 136;
  const padded = new Uint8Array(Math.ceil((input.length + 1) / rate) * rate);
  padded.set(input);
  padded[input.length] = (padded[input.length] ?? 0) | 0x01;
  padded[padded.length - 1] = (padded[padded.length - 1] ?? 0) | 0x80;
  const state: bigint[] = new Array<bigint>(25).fill(0n);
  const view = new DataView(padded.buffer);
  for (let offset = 0; offset < padded.length; offset += rate) {
    for (let i = 0; i < rate / 8; i++) {
      state[i] = state[i]! ^ view.getBigUint64(offset + i * 8, true);
    }
    keccakF(state);
  }
  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < 4; i++) outView.setBigUint64(i * 8, state[i]!, true);
  return Buffer.from(out).toString("hex");
}

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function sha256(data: Uint8Array): Buffer {
  return createHash("sha256").update(data).digest();
}

/** Decoded base58check payload (version byte plus data), or null on a bad character or checksum. */
function base58CheckDecode(text: string): Uint8Array | null {
  if (text.length === 0) return null;
  let value = 0n;
  for (const ch of text) {
    const digit = BASE58.indexOf(ch);
    if (digit < 0) return null;
    value = value * 58n + BigInt(digit);
  }
  const bytes: number[] = [];
  while (value > 0n) {
    bytes.unshift(Number(value & 0xffn));
    value >>= 8n;
  }
  let zeros = 0;
  while (zeros < text.length && text[zeros] === "1") zeros++;
  const raw = Uint8Array.from([...new Array<number>(zeros).fill(0), ...bytes]);
  if (raw.length < 5) return null;
  const body = raw.subarray(0, raw.length - 4);
  const checksum = Buffer.from(raw.subarray(raw.length - 4));
  return sha256(sha256(body)).subarray(0, 4).equals(checksum) ? body : null;
}

const BECH32_ALPHABET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";

function bech32Polymod(values: readonly number[]): number {
  const generators = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= generators[i]!;
  }
  return chk >>> 0;
}

function convertBits(data: readonly number[], from: number, to: number): number[] | null {
  let acc = 0;
  let bits = 0;
  const out: number[] = [];
  for (const v of data) {
    acc = (acc << from) | v;
    bits += from;
    while (bits >= to) {
      bits -= to;
      out.push((acc >> bits) & ((1 << to) - 1));
    }
    acc &= (1 << bits) - 1;
  }
  // Strict: leftover padding must be fewer than `from` bits and all zero.
  return bits >= from || acc !== 0 ? null : out;
}

function isBitcoinBech32(address: string): boolean {
  if (address.length < 14 || address.length > 74) return false;
  if (address !== address.toLowerCase() && address !== address.toUpperCase()) return false;
  const text = address.toLowerCase();
  if (!text.startsWith("bc1")) return false;
  const data: number[] = [];
  for (const ch of text.slice(3)) {
    const v = BECH32_ALPHABET.indexOf(ch);
    if (v < 0) return false;
    data.push(v);
  }
  if (data.length < 7) return false;
  const hrpExpanded = [0x62 >> 5, 0x63 >> 5, 0, 0x62 & 31, 0x63 & 31];
  const polymod = bech32Polymod([...hrpExpanded, ...data]);
  const version = data[0]!;
  const program = convertBits(data.slice(1, -6), 5, 8);
  if (program === null) return false;
  if (version === 0) return polymod === 1 && (program.length === 20 || program.length === 32);
  if (version === 1) return polymod === 0x2bc830a3 && program.length === 32;
  return false;
}

function isBitcoinAddress(address: string): boolean {
  if (/^[13]/.test(address)) {
    if (address.length < 26 || address.length > 35) return false;
    const body = base58CheckDecode(address);
    if (body === null || body.length !== 21) return false;
    return (address[0] === "1" && body[0] === 0x00) || (address[0] === "3" && body[0] === 0x05);
  }
  return isBitcoinBech32(address);
}

function isTronAddress(address: string): boolean {
  if (address.length !== 34 || address[0] !== "T") return false;
  const body = base58CheckDecode(address);
  return body !== null && body.length === 21 && body[0] === 0x41;
}

function isEvmAddress(address: string): boolean {
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return false;
  const hex = address.slice(2);
  if (hex === hex.toLowerCase() || hex === hex.toUpperCase()) return true;
  const hash = keccak256Hex(Buffer.from(hex.toLowerCase(), "ascii"));
  for (let i = 0; i < 40; i++) {
    const letter = hex[i]!;
    if (!/[a-fA-F]/.test(letter)) continue;
    const shouldBeUpper = parseInt(hash[i]!, 16) >= 8;
    if ((letter === letter.toUpperCase()) !== shouldBeUpper) return false;
  }
  return true;
}

const CHAIN_VALIDATORS: Readonly<Record<PayoutChain, (address: string) => boolean>> = {
  BTC: isBitcoinAddress,
  TRON: isTronAddress,
  ETHEREUM: isEvmAddress,
  BSC: isEvmAddress,
};

/** True when the asset/network pair is a D-05 rail and the address is valid for that network. */
export function isValidPayoutWalletAddress(
  asset: string,
  network: string,
  address: string,
): boolean {
  const rail = resolvePayoutRail(asset, network);
  return rail !== null && CHAIN_VALIDATORS[rail.chain](address);
}

/** Letter case carries no identity for EVM and bech32; Base58 (Tron, Bitcoin legacy) is exact. */
function comparableAddress(chain: PayoutChain, address: string): string {
  return chain === "ETHEREUM" || chain === "BSC" || /^bc1/i.test(address)
    ? address.toLowerCase()
    : address;
}

/**
 * P-09G: true when the address is on the refused list of its rail (USDT token contract, zero or
 * burn address, `PAYOUT_NON_DESTINATION_ADDRESSES`). False for an unknown rail. The HTTP schemas use
 * this; the firm's own wallets come from configuration and stay a service check.
 */
export function isPayoutNonDestinationAddress(
  asset: string,
  network: string,
  address: string,
): boolean {
  const rail = resolvePayoutRail(asset, network);
  if (rail === null) return false;
  const wanted = comparableAddress(rail.chain, address);
  return PAYOUT_NON_DESTINATION_ADDRESSES[rail.chain].some(
    (refused) => comparableAddress(rail.chain, refused) === wanted,
  );
}
