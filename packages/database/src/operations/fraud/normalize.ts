import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import type { IdentitySignalType } from "./constants.js";

/**
 * F-01 (D-37): canonical forms of the linkage signals. Only the HMAC of a canonical form is ever
 * stored (`identity_signals.signal_hash`); the canonical value itself never leaves memory. A
 * `null` result means the value carries no linkage information and must be skipped.
 */

// Letters NFKD does not decompose, folded to their common ASCII spelling.
const LETTER_FOLDS: Readonly<Record<string, string>> = {
  ß: "ss",
  ø: "o",
  đ: "d",
  ð: "d",
  ł: "l",
  æ: "ae",
  œ: "oe",
  ı: "i",
  þ: "th",
};

function foldText(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[ßøđðłæœıþ]/gu, (letter) => LETTER_FOLDS[letter] ?? letter);
}

/** Name tokens, folded and sorted: robust to diacritics, case, punctuation, and to a name that
 * was split differently across the first/last fields or entered in the other order. */
export function normalizePersonName(firstName: string, lastName: string): string | null {
  const tokens = foldText(`${firstName} ${lastName}`)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token.length > 0)
    .sort();
  return tokens.length === 0 ? null : tokens.join(" ");
}

/** `YYYY-MM-DD` that is a real calendar date, else null. */
export function normalizeDateOfBirth(value: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (match === null) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])] as const;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day ||
    year < 1900
  )
    return null;
  return `${match[1]}-${match[2]}-${match[3]}`;
}

/** KYC identity: normalised name and ISO date of birth. */
export function normalizeKycIdentity(
  firstName: string,
  lastName: string,
  dateOfBirth: string,
): string | null {
  const name = normalizePersonName(firstName, lastName);
  const dob = normalizeDateOfBirth(dateOfBirth);
  return name === null || dob === null ? null : `${name}|${dob}`;
}

/** Lowercase; plus-tags removed everywhere; Gmail ignores dots, so they are removed too. */
export function normalizeEmailForLinkage(email: string): string | null {
  const trimmed = email.trim().toLowerCase();
  const at = trimmed.lastIndexOf("@");
  if (at < 1 || at === trimmed.length - 1) return null;
  let local = trimmed.slice(0, at);
  let domain = trimmed.slice(at + 1);
  const plus = local.indexOf("+");
  if (plus >= 0) local = local.slice(0, plus);
  if (domain === "googlemail.com") domain = "gmail.com";
  if (domain === "gmail.com") local = local.replaceAll(".", "");
  return local.length === 0 ? null : `${local}@${domain}`;
}

/** International digits (E.164 without the plus). KYC enforces `+<country><number>`; a number
 * without an explicit `+` or `00` prefix has no reliable country and is skipped rather than
 * guessed, because a wrong guess would link strangers. */
export function normalizePhone(phone: string): string | null {
  const trimmed = phone.trim();
  const digits = trimmed.replace(/\D+/g, "");
  let international: string;
  if (trimmed.startsWith("+")) international = digits;
  else if (digits.startsWith("00")) international = digits.slice(2);
  else return null;
  return /^[1-9]\d{6,14}$/.test(international) ? international : null;
}

/** EVM addresses are case-insensitive (mixed case is only a checksum); bech32 is case-insensitive
 * but not mixed; base58 (TRON, legacy Bitcoin) is case-sensitive and preserved. */
export function normalizeWalletForLinkage(wallet: string): string | null {
  const trimmed = wallet.trim();
  if (trimmed.length < 8 || trimmed.length > 256) return null;
  if (/^0x[0-9a-fA-F]{40}$/.test(trimmed)) return trimmed.toLowerCase();
  if (/^(?:bc1|tb1|bcrt1|ltc1)[0-9a-z]+$/i.test(trimmed)) {
    const lower = trimmed.toLowerCase();
    if (trimmed === lower || trimmed === trimmed.toUpperCase()) return lower;
    return trimmed;
  }
  return trimmed;
}

/** Device identifiers are opaque client strings; only blank or oversized values are rejected. */
export function normalizeDeviceId(deviceId: string): string | null {
  const trimmed = deviceId.trim();
  return trimmed.length >= 8 && trimmed.length <= 200 ? trimmed : null;
}

function ipv4Octets(address: string): readonly [number, number, number, number] | null {
  const parts = address.split(".");
  if (parts.length !== 4) return null;
  const octets = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : NaN));
  if (octets.some((octet) => !Number.isInteger(octet) || octet > 255)) return null;
  return octets as unknown as readonly [number, number, number, number];
}

/** Loopback, private, link-local, CGNAT, documentation, benchmark, multicast and reserved space:
 * addresses many unrelated users share, so they carry no linkage information. */
function isNonPublicIpv4([a, b, c]: readonly [number, number, number, number]): boolean {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 0 && c === 2) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}

/** Expands an IPv6 literal into eight 16-bit groups, or null. */
function ipv6Groups(address: string): readonly number[] | null {
  let text = address.split("%")[0] ?? address;
  const embedded = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text);
  if (embedded !== null) {
    const octets = ipv4Octets(embedded[1]!);
    if (octets === null) return null;
    const high = ((octets[0] << 8) | octets[1]).toString(16);
    const low = ((octets[2] << 8) | octets[3]).toString(16);
    text = `${text.slice(0, text.length - embedded[1]!.length)}${high}:${low}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const parse = (segment: string): number[] | null => {
    if (segment === "") return [];
    const groups = segment
      .split(":")
      .map((group) => (/^[0-9a-f]{1,4}$/i.test(group) ? parseInt(group, 16) : NaN));
    return groups.some(Number.isNaN) ? null : groups;
  };
  const head = parse(halves[0] ?? "");
  const tail = halves.length === 2 ? parse(halves[1] ?? "") : [];
  if (head === null || tail === null) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const missing = 8 - head.length - tail.length;
  if (missing < 1) return null;
  return [...head, ...new Array<number>(missing).fill(0), ...tail];
}

/**
 * Public addresses only. IPv4 is kept whole (/32); IPv6 is reduced to its /64, the unit a single
 * subscriber holds, so privacy-extension address rotation cannot hide a household.
 */
export function normalizeIp(address: string): string | null {
  const trimmed = address.trim();
  const family = isIP(trimmed.split("%")[0] ?? trimmed);
  if (family === 4) {
    const octets = ipv4Octets(trimmed);
    return octets === null || isNonPublicIpv4(octets)
      ? null
      : trimmed.split(".").map(Number).join(".");
  }
  if (family !== 6) return null;
  const groups = ipv6Groups(trimmed);
  if (groups === null) return null;
  // IPv4-mapped (::ffff:a.b.c.d): the embedded IPv4 address decides.
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
    const octets = [groups[6]! >> 8, groups[6]! & 255, groups[7]! >> 8, groups[7]! & 255] as const;
    return isNonPublicIpv4(octets) ? null : octets.join(".");
  }
  const first = groups[0]!;
  const unspecifiedOrLoopback = groups.slice(0, 7).every((group) => group === 0) && groups[7]! <= 1;
  if (
    unspecifiedOrLoopback ||
    (first & 0xfe00) === 0xfc00 || // fc00::/7 unique local
    (first & 0xffc0) === 0xfe80 || // fe80::/10 link local
    (first & 0xff00) === 0xff00 || // multicast
    (first === 0x2001 && groups[1] === 0x0db8) || // documentation
    (first === 0x2001 && groups[1] === 0) || // Teredo
    first === 0x2002 || // 6to4 embeds an IPv4 address of the gateway
    (first === 0x0064 && groups[1] === 0xff9b) // NAT64
  )
    return null;
  return `${groups
    .slice(0, 4)
    .map((group) => group.toString(16).padStart(4, "0"))
    .join(":")}::/64`;
}

/** Domain-separated blind index: HMAC-SHA256 over `<type>\0<canonical value>`, lowercase hex. */
export function identitySignalHash(
  key: Uint8Array,
  type: IdentitySignalType,
  canonicalValue: string,
): string {
  return createHmac("sha256", key).update(`${type}\u0000${canonicalValue}`, "utf8").digest("hex");
}
