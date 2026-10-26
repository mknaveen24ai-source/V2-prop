import type { AppEnvironment } from "./environment.js";

/**
 * Committed local-only key material. These values are public (source and `.env.example`), so
 * every service refuses them outside `local` / `test`. This is the single placeholder list.
 */
export const LOCAL_ONLY_SECRETS = Object.freeze({
  TRADER_JWT_SECRET: "bG9jYWwtb25seS10cmFkZXItc2lnbmluZy1rZXktdjIhIQ==",
  ADMIN_JWT_SECRET: "bG9jYWwtb25seS1hZG1pbi1zaWduaW5nLWtleS12MiEhISE=",
  SUPPORT_JWT_SECRET: "bG9jYWwtb25seS1zdXBwb3J0LXNpZ25pbmcta2V5LXYyISE=",
  ADMIN_TOTP_ENCRYPTION_KEY: "bG9jYWwtb25seS1hZG1pbi10b3RwLWtleS12MiEhISE=",
  AUTH_EMAIL_ENCRYPTION_KEY_BASE64: "bG9jYWwtb25seS1hdXRoLWVtYWlsLWtleS12MiEhISE=",
  INTERNAL_SERVICE_AUTH_SECRET: "bG9jYWwtb25seS1pbnRlcm5hbC1zZXJ2aWNlLWtleS12MSEh",
  KYC_DATA_ENCRYPTION_KEY_BASE64: "bG9jYWwtb25seS1reWMta2V5LXYyLTMyYnl0ZXMhISE=",
  PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64: "bG9jYWwtb25seS1wYXlvdXQta2V5LXYyLTMyYnl0ZSE=",
  IDENTITY_LINKAGE_HMAC_KEY_BASE64: "bG9jYWwtb25seS1pZGVudGl0eS1obWFjLWtleS12MSE=",
  DSAR_EXPORT_ENCRYPTION_KEY_BASE64: "bG9jYWwtb25seS1kc2FyLWV4cG9ydC1rZXktdjEhISE=",
});

/** The pre-S-03 hard-coded mock callback secret. It is public, so it is refused everywhere. */
export const PUBLIC_MOCK_CALLBACK_SECRET = "mock-plisio-secret";

const KNOWN_PLACEHOLDER_SECRETS: ReadonlySet<string> = new Set(Object.values(LOCAL_ONLY_SECRETS));
const canonicalBase64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const REQUIRED_ENTROPY_BITS = 256;
const MIN_DISTINCT_BYTES = 16;
const PRINTABLE_ASCII_BITS = Math.log2(95);

/** Only these environments may run on committed key material. */
export function allowsLocalSecrets(appEnv: AppEnvironment): boolean {
  return appEnv === "local" || appEnv === "test";
}

export function isKnownPlaceholderSecret(encoded: string): boolean {
  return KNOWN_PLACEHOLDER_SECRETS.has(encoded);
}

export function decodeCanonicalBase64(value: string): Buffer | null {
  if (value.length === 0 || !canonicalBase64.test(value)) return null;
  const decoded = Buffer.from(value, "base64");
  return decoded.toString("base64") === value ? decoded : null;
}

export function isObviousWeakKey(encoded: string, decoded: Buffer): boolean {
  const encodedMaterial = encoded.replace(/=+$/, "");
  return (
    new Set(encodedMaterial).size <= 1 ||
    (decoded.length > 0 && decoded.every((byte) => byte === decoded[0]))
  );
}

/**
 * Conservative upper bound on key entropy: printable-ASCII material (a typed or text-derived
 * secret) carries at most log2(95) bits per byte, and repeated patterns are rejected outright.
 * Output of `openssl rand -base64 32` passes; a base64-encoded passphrase does not.
 */
export function hasDeploymentEntropy(decoded: Buffer): boolean {
  if (new Set(decoded).size < MIN_DISTINCT_BYTES) return false;
  const printable = decoded.every((byte) => byte >= 0x20 && byte <= 0x7e);
  return decoded.length * (printable ? PRINTABLE_ASCII_BITS : 8) >= REQUIRED_ENTROPY_BITS;
}

/** Deployment-only refusal for a secret that already passed its format and length checks. */
export function deploymentSecretProblem(
  appEnv: AppEnvironment,
  encoded: string,
  decoded: Buffer,
): "placeholder" | "entropy" | null {
  if (allowsLocalSecrets(appEnv)) return null;
  if (isKnownPlaceholderSecret(encoded)) return "placeholder";
  return hasDeploymentEntropy(decoded) ? null : "entropy";
}
