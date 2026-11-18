import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { DataKeyring } from "@propfirm/config/server";
import * as argon2 from "argon2";
import { FieldCipher, FieldEncryptionError } from "../../../platform/security/field-encryption.js";

export interface PasswordHashParameters {
  readonly memoryKiB: number;
  readonly timeCost: number;
  readonly parallelism: number;
}

export function hashPassword(
  password: string,
  parameters: PasswordHashParameters,
): Promise<string> {
  return argon2.hash(password, {
    type: argon2.argon2id,
    memoryCost: parameters.memoryKiB,
    timeCost: parameters.timeCost,
    parallelism: parameters.parallelism,
  });
}

export function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  return argon2.verify(passwordHash, password);
}

export function randomSecret(bytes = 32): string {
  if (bytes < 32) throw new RangeError("Authentication secrets require at least 256 bits");
  return randomBytes(bytes).toString("base64url");
}

export function secretHash(secret: string): string {
  return createHash("sha256").update(secret, "utf8").digest("hex");
}

export function constantTimeHashEqual(storedHash: string, candidateSecret: string): boolean {
  const candidate = secretHash(candidateSecret);
  const left = Buffer.from(storedHash);
  const right = Buffer.from(candidate);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function encodeRefreshCredential(sessionId: string, secret: string): string {
  return `${sessionId}.${secret}`;
}

export function decodeRefreshCredential(
  value: string,
): Readonly<{ sessionId: string; secret: string }> {
  const separator = value.indexOf(".");
  if (separator < 1) throw new Error("REFRESH_CREDENTIAL_INVALID");
  const sessionId = value.slice(0, separator);
  const secret = value.slice(separator + 1);
  if (secret.length < 43) throw new Error("REFRESH_CREDENTIAL_INVALID");
  return Object.freeze({ sessionId, secret });
}

/**
 * S-15: admin TOTP seeds use the shared key-id envelope (`v1:<kid>:<nonce>.<tag>.<ciphertext>`,
 * base64url parts) so the key can rotate. A value without a prefix was written before key ids
 * existed (today's exact body format) and decrypts with the current key or a previous one.
 * Errors keep the historical codes; no key, seed or ciphertext ever appears in an error.
 */
const TOTP_KEY_ID = /^v1:([A-Za-z0-9_-]{1,32}):/;

function totpCipher(keyring: DataKeyring): FieldCipher {
  try {
    return new FieldCipher(keyring, "base64url");
  } catch (error) {
    throw new Error("TOTP_ENCRYPTION_KEY_INVALID", { cause: error });
  }
}

export function encryptTotpSecret(plaintext: string, keyring: DataKeyring): string {
  return totpCipher(keyring).encrypt(plaintext);
}

export function decryptTotpSecret(encrypted: string, keyring: DataKeyring): string {
  const cipher = totpCipher(keyring);
  try {
    return cipher.decrypt(encrypted);
  } catch (error) {
    if (error instanceof FieldEncryptionError && error.message === "FIELD_ENCRYPTION_KEY_UNKNOWN")
      throw new Error("TOTP_KEY_UNKNOWN", { cause: error });
    // S-10 (a truncated tag) and a failed authentication both land here.
    throw new Error("TOTP_SECRET_INVALID", { cause: error });
  }
}

/** The key id a stored value names, or null for a legacy value written without one. */
export function totpKeyId(encrypted: string): string | null {
  return TOTP_KEY_ID.exec(encrypted)?.[1] ?? null;
}
