import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import * as argon2 from "argon2";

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

export function encryptTotpSecret(plaintext: string, base64Key: string): string {
  const key = Buffer.from(base64Key, "base64");
  if (key.length !== 32) throw new Error("TOTP_ENCRYPTION_KEY_INVALID");
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: 16 });
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return [nonce, cipher.getAuthTag(), ciphertext]
    .map((part) => part.toString("base64url"))
    .join(".");
}

export function decryptTotpSecret(encrypted: string, base64Key: string): string {
  const key = Buffer.from(base64Key, "base64");
  const parts = encrypted.split(".");
  if (key.length !== 32 || parts.length !== 3) throw new Error("TOTP_SECRET_INVALID");
  const [noncePart, tagPart, ciphertextPart] = parts;
  if (noncePart === undefined || tagPart === undefined || ciphertextPart === undefined) {
    throw new Error("TOTP_SECRET_INVALID");
  }
  // S-10: only a full 16-byte GCM tag may authenticate.
  const tag = Buffer.from(tagPart, "base64url");
  if (tag.length !== 16) throw new Error("TOTP_SECRET_INVALID");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(noncePart, "base64url"), {
    authTagLength: 16,
  });
  decipher.setAuthTag(tag);
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertextPart, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}
