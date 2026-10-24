/** Secrets must never reach the audit trail: raw passwords, TOTP/recovery codes, re-auth proofs,
 * tokens, cookies, CSRF values and authorization headers are replaced before storage. */
const SECRET_WORDS: ReadonlySet<string> = new Set([
  "password",
  "passwords",
  "passcode",
  "passphrase",
  "token",
  "tokens",
  "secret",
  "secrets",
  "totp",
  "otp",
  "proof",
  "cookie",
  "cookies",
  "csrf",
  "authorization",
  "credential",
  "credentials",
  "signature",
  "apikey",
  "mnemonic",
  "recovery",
]);

export const REDACTED = "[REDACTED]";
const MAXIMUM_SERIALIZED_LENGTH = 32_768;
const MAXIMUM_STRING_LENGTH = 4_000;
const MAXIMUM_DEPTH = 8;

function words(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 0);
}

export function isSecretKey(key: string): boolean {
  const parts = words(key);
  if (parts.some((word) => SECRET_WORDS.has(word))) return true;
  // `apiKey`, `private_key`, `secretKey`: a key that is itself the credential.
  if (parts.includes("key") && parts.some((word) => ["api", "private", "signing"].includes(word)))
    return true;
  // `twoFactorCode`, `verificationCode`, `2faCode`: a code that proves a second factor.
  return (
    parts.includes("code") &&
    parts.some((word) => ["factor", "verification", "2fa", "mfa", "auth"].includes(word))
  );
}

function redact(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  if (typeof value === "boolean") return value;
  if (typeof value === "string")
    return value.length > MAXIMUM_STRING_LENGTH
      ? `${value.slice(0, MAXIMUM_STRING_LENGTH)}...[TRUNCATED]`
      : value;
  if (value instanceof Date) return value.toISOString();
  if (typeof value !== "object") return "[UNSERIALIZABLE]";
  if (depth >= MAXIMUM_DEPTH || seen.has(value)) return "[TRUNCATED]";
  seen.add(value);
  try {
    if (Array.isArray(value)) return value.map((entry) => redact(entry, depth + 1, seen));
    const output: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (entry === undefined) continue;
      output[key] = isSecretKey(key) ? REDACTED : redact(entry, depth + 1, seen);
    }
    return output;
  } finally {
    seen.delete(value);
  }
}

/** A JSON-safe, secret-free, size-bounded copy of `value`. `undefined` and `null` both become
 * SQL NULL (returned as `null`). */
export function redactForAudit(value: unknown): unknown {
  if (value === undefined || value === null) return null;
  const redacted = redact(value, 0, new WeakSet());
  const serialized = JSON.stringify(redacted);
  if (serialized.length <= MAXIMUM_SERIALIZED_LENGTH) return redacted;
  return { truncated: true, originalLength: serialized.length };
}
