import path from "node:path";
import { z } from "zod";
import {
  ConfigurationError,
  LOCAL_PORTS,
  baseEnvironmentSchema,
  portSchema,
  urlSchema,
} from "./environment.js";
import {
  NOWPAYMENTS_IPN_SIGNATURE_PROFILES,
  NOWPAYMENTS_PRODUCTION_API_URL,
  checkNowPayments,
  parseNowPaymentsPayCurrencies,
  type NowPaymentsIpnSignatureProfile,
  type NowPaymentsPayCurrency,
} from "./nowpayments.js";
import { readRawEnvironment } from "./raw-environment.js";
import {
  LOCAL_ONLY_SECRETS,
  PUBLIC_MOCK_CALLBACK_SECRET,
  allowsLocalSecrets,
  decodeCanonicalBase64,
  deploymentSecretProblem,
  isKnownPlaceholderSecret,
  isObviousWeakKey,
} from "./secrets.js";
import type { AppEnvironment, LogLevel, NodeEnvironment } from "./environment.js";

export {
  NOWPAYMENTS_ASSET_NETWORKS,
  NOWPAYMENTS_IPN_PATH,
  NOWPAYMENTS_IPN_SIGNATURE_PROFILES,
  NOWPAYMENTS_PRODUCTION_API_URL,
  NOWPAYMENTS_SANDBOX_API_URL,
  parseNowPaymentsPayCurrencies,
} from "./nowpayments.js";
export type {
  NowPaymentsAsset,
  NowPaymentsIpnSignatureProfile,
  NowPaymentsNetwork,
  NowPaymentsPayCurrency,
} from "./nowpayments.js";
import type { RawEnvironment } from "./raw-environment.js";

/** O-01: `https://<public key>@<host>/<project>`. Blank means error tracking is off. */
const SENTRY_DSN_PATTERN = /^https?:\/\/[^\s/@]+@[^\s/]+\/[A-Za-z0-9_.-]+$/;

const infrastructureEnvironmentSchema = baseEnvironmentSchema.extend({
  DATABASE_URL: urlSchema,
  REDIS_URL: urlSchema,
  SENTRY_DSN: z
    .string()
    .trim()
    .optional()
    .transform((value) => (value === "" ? undefined : value))
    .refine(
      (value) => value === undefined || SENTRY_DSN_PATTERN.test(value),
      "Must be a Sentry DSN, https://<key>@<host>/<project>",
    ),
  SENTRY_RELEASE: z.string().trim().min(1).max(200).optional(),
  CRASH_FLUSH_TIMEOUT_MS: z.coerce.number().int().min(100).max(10_000).default(2_000),
});

const positiveSeconds = z.coerce.number().int().positive();
const positiveMilliseconds = z.coerce.number().int().positive();
const positiveDecimalString = z.string().regex(/^(?:0|[1-9]\d*)(?:\.\d+)?$/);
const publicOriginSchema = z
  .string()
  .url()
  .refine((value) => {
    const url = new URL(value);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      url.username === "" &&
      url.password === "" &&
      url.pathname === "/" &&
      url.search === "" &&
      url.hash === ""
    );
  }, "Must be a credential-free HTTP or HTTPS origin");
const launchMarketDataSymbols = [
  "EURUSD",
  "GBPUSD",
  "USDJPY",
  "USDCHF",
  "AUDUSD",
  "USDCAD",
  "NZDUSD",
  "EURGBP",
  "EURJPY",
  "GBPJPY",
  "EURCHF",
  "EURCAD",
  "EURAUD",
  "GBPAUD",
  "GBPCAD",
  "GBPCHF",
  "AUDJPY",
  "AUDCAD",
  "CADJPY",
  "CHFJPY",
  "XAUUSD",
  "XAGUSD",
  "US30",
  "US500",
  "NAS100",
  "GER40",
  "UK100",
  "JP225",
  "FRA40",
  "AUS200",
] as const;
const launchMarketDataSymbolSet = new Set<string>(launchMarketDataSymbols);
const defaultMarketDataSymbols = launchMarketDataSymbols.join(",");
const localTraderSecret = LOCAL_ONLY_SECRETS.TRADER_JWT_SECRET;
const localAdminSecret = LOCAL_ONLY_SECRETS.ADMIN_JWT_SECRET;
const localSupportSecret = LOCAL_ONLY_SECRETS.SUPPORT_JWT_SECRET;
const localTotpEncryptionKey = LOCAL_ONLY_SECRETS.ADMIN_TOTP_ENCRYPTION_KEY;
const localAuthEmailEncryptionKey = LOCAL_ONLY_SECRETS.AUTH_EMAIL_ENCRYPTION_KEY_BASE64;
const localInternalServiceSecret = LOCAL_ONLY_SECRETS.INTERNAL_SERVICE_AUTH_SECRET;
const localEngineInternalUrl = "http://127.0.0.1:4100";
const localApiInternalUrl = "http://127.0.0.1:4000/api/v1";

/** S-01: outside local/test, a well-formed key must also carry 256 bits of entropy. */
function requireDeploymentEntropy(
  context: z.RefinementCtx,
  appEnv: AppEnvironment,
  secrets: readonly (readonly [field: string, encoded: string, decoded: Buffer | null])[],
): void {
  for (const [field, encoded, decoded] of secrets) {
    if (decoded === null || deploymentSecretProblem(appEnv, encoded, decoded) !== "entropy") {
      continue;
    }
    context.addIssue({
      code: "custom",
      path: [field],
      message: "Deployment keys need 256 bits of entropy (generate with openssl rand -base64 32)",
    });
  }
}

/** O-01: events leave the VPS, so outside local/test the DSN must be HTTPS. */
function requireSecureErrorTracking(
  context: z.RefinementCtx,
  value: Readonly<{ APP_ENV: AppEnvironment; SENTRY_DSN?: string | undefined }>,
): void {
  if (
    value.SENTRY_DSN !== undefined &&
    !allowsLocalSecrets(value.APP_ENV) &&
    !value.SENTRY_DSN.startsWith("https://")
  ) {
    context.addIssue({
      code: "custom",
      path: ["SENTRY_DSN"],
      message: "Staging and production error tracking must use an HTTPS DSN",
    });
  }
}

const dataKeyIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,32}$/);

interface DataKey {
  readonly id: string;
  readonly keyBase64: string;
}

/** `id:base64,id:base64` decrypt-only keys kept after a rotation; null when malformed. */
function parsePreviousDataKeys(raw: string | undefined): readonly DataKey[] | null {
  if (raw === undefined || raw.trim() === "") return [];
  const keys: DataKey[] = [];
  for (const entry of raw.split(",")) {
    const separator = entry.indexOf(":");
    const id = entry.slice(0, separator).trim();
    const keyBase64 = entry.slice(separator + 1).trim();
    if (separator < 1 || !dataKeyIdSchema.safeParse(id).success) return null;
    keys.push({ id, keyBase64 });
  }
  return keys;
}

/**
 * S-02: KYC and payout-destination AES-256-GCM keys are validated at boot like every other
 * secret: canonical base64 of exactly 32 strong bytes everywhere, and no placeholder or
 * low-entropy key outside local/test. Previous (decrypt-only) keys follow the same rules.
 */
function checkDataKeyring(
  context: z.RefinementCtx,
  appEnv: AppEnvironment,
  field: string,
  current: DataKey,
  previousField: string,
  previousRaw: string | undefined,
  options: Readonly<{ currentValidatedElsewhere?: boolean }> = {},
): void {
  const previous = parsePreviousDataKeys(previousRaw);
  if (previous === null) {
    context.addIssue({
      code: "custom",
      path: [previousField],
      message: "Previous data keys must be a comma-separated list of id:base64 entries",
    });
  }
  const keys: readonly (readonly [string, DataKey])[] = [
    [field, current],
    ...(previous ?? []).map((key) => [previousField, key] as const),
  ];
  for (const [path, key] of options.currentValidatedElsewhere === true ? keys.slice(1) : keys) {
    const decoded = decodeCanonicalBase64(key.keyBase64);
    if (decoded === null || decoded.length !== 32 || isObviousWeakKey(key.keyBase64, decoded)) {
      context.addIssue({
        code: "custom",
        path: [path],
        message: "Data encryption keys must be canonical base64 with exactly 32 strong bytes",
      });
      continue;
    }
    const problem = deploymentSecretProblem(appEnv, key.keyBase64, decoded);
    if (problem !== null) {
      context.addIssue({
        code: "custom",
        path: [path],
        message:
          problem === "placeholder"
            ? "Data encryption keys must be explicitly configured outside local and test"
            : "Deployment keys need 256 bits of entropy (generate with openssl rand -base64 32)",
      });
    }
  }
  const ids = keys.map(([, key]) => key.id);
  const material = keys.map(([, key]) => key.keyBase64);
  if (new Set(ids).size !== ids.length || new Set(material).size !== material.length) {
    context.addIssue({
      code: "custom",
      path: [previousField],
      message: "Data key ids and key material must be unique within a keyring",
    });
  }
}

function dataKeyring(current: DataKey, previousRaw: string | undefined) {
  return Object.freeze({
    current: Object.freeze(current),
    previous: Object.freeze(
      (parsePreviousDataKeys(previousRaw) ?? []).map((key) => Object.freeze({ ...key })),
    ),
  });
}

function internalServiceSecretIsWeak(encoded: string, decoded: Buffer | null): boolean {
  return decoded === null || decoded.length < 32 || isObviousWeakKey(encoded, decoded);
}

function isDedicatedAuthEmailKey(encoded: string | undefined): boolean {
  if (encoded === undefined || encoded === localAuthEmailEncryptionKey) return false;
  const decoded = decodeCanonicalBase64(encoded);
  return decoded !== null && decoded.length === 32 && !isObviousWeakKey(encoded, decoded);
}

/**
 * P-02 (D-45): chain data sources for the payout reconciliation. The defaults are free public
 * endpoints (mempool.space, TronGrid, public Ethereum/BSC JSON-RPC); each chain's URL and optional
 * API key are env settings so a paid provider can be swapped in without a code change. The
 * firm wallets pin the sender of a payout transfer; production requires all four (P-06).
 */
const optionalSecretText = z
  .string()
  .trim()
  .optional()
  .transform((value) => (value === "" ? undefined : value));
const confirmationsSchema = (fallback: number) =>
  z.coerce.number().int().min(1).max(1_000).default(fallback);
const payoutChainEnvironment = {
  PAYOUT_RECONCILIATION_BATCH_SIZE: z.coerce.number().int().positive().max(50).default(10),
  PAYOUT_RECONCILIATION_GRACE_SECONDS: positiveSeconds.max(2_592_000).default(86_400),
  PAYOUT_RECONCILIATION_BASE_BACKOFF_SECONDS: positiveSeconds.default(60),
  PAYOUT_RECONCILIATION_MAX_BACKOFF_SECONDS: positiveSeconds.default(3_600),
  PAYOUT_CHAIN_REQUEST_TIMEOUT_MS: positiveMilliseconds.max(30_000).default(8_000),
  PAYOUT_BTC_API_URL: urlSchema.default("https://mempool.space/api"),
  PAYOUT_BTC_API_KEY: optionalSecretText,
  PAYOUT_BTC_CONFIRMATIONS: confirmationsSchema(2),
  PAYOUT_TRON_API_URL: urlSchema.default("https://api.trongrid.io"),
  PAYOUT_TRON_API_KEY: optionalSecretText,
  PAYOUT_TRON_CONFIRMATIONS: confirmationsSchema(20),
  PAYOUT_ETHEREUM_RPC_URL: urlSchema.default("https://ethereum-rpc.publicnode.com"),
  PAYOUT_ETHEREUM_RPC_API_KEY: optionalSecretText,
  PAYOUT_ETHEREUM_CONFIRMATIONS: confirmationsSchema(12),
  PAYOUT_BSC_RPC_URL: urlSchema.default("https://bsc-dataseed.binance.org"),
  PAYOUT_BSC_RPC_API_KEY: optionalSecretText,
  PAYOUT_BSC_CONFIRMATIONS: confirmationsSchema(15),
  PAYOUT_FIRM_WALLET_BTC: optionalSecretText,
  PAYOUT_FIRM_WALLET_TRON: optionalSecretText,
  PAYOUT_FIRM_WALLET_ETHEREUM: optionalSecretText,
  PAYOUT_FIRM_WALLET_BSC: optionalSecretText,
};
const PAYOUT_CHAIN_URL_FIELDS = [
  "PAYOUT_BTC_API_URL",
  "PAYOUT_TRON_API_URL",
  "PAYOUT_ETHEREUM_RPC_URL",
  "PAYOUT_BSC_RPC_URL",
] as const;
const PAYOUT_FIRM_WALLET_FIELDS = [
  "PAYOUT_FIRM_WALLET_BTC",
  "PAYOUT_FIRM_WALLET_TRON",
  "PAYOUT_FIRM_WALLET_ETHEREUM",
  "PAYOUT_FIRM_WALLET_BSC",
] as const;

const apiEnvironmentSchema = infrastructureEnvironmentSchema
  .extend({
    API_DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(64).default(10),
    PORT: portSchema.optional(),
    API_PORT: portSchema.default(LOCAL_PORTS.api),
    API_METRICS_PORT: portSchema.default(LOCAL_PORTS.apiMetrics),
    CORS_ALLOWED_ORIGINS: z
      .string()
      .default("http://localhost:3000,http://localhost:3001,http://localhost:3002"),
    TRUSTED_PROXY_HOPS: z.coerce.number().int().min(0).max(8).optional(),
    BROKER_TIME_ZONE: z.string().trim().min(1).optional(),
    TRADER_JWT_SECRET: z.string().default(localTraderSecret),
    ADMIN_JWT_SECRET: z.string().default(localAdminSecret),
    SUPPORT_JWT_SECRET: z.string().default(localSupportSecret),
    AUTH_JWT_ISSUER: z.string().min(1).default("propfirm-v2"),
    TRADER_JWT_AUDIENCE: z.string().min(1).default("propfirm-v2-trader"),
    ADMIN_JWT_AUDIENCE: z.string().min(1).default("propfirm-v2-admin"),
    SUPPORT_JWT_AUDIENCE: z.string().min(1).default("propfirm-v2-support"),
    ENGINE_INTERNAL_URL: urlSchema.default(localEngineInternalUrl),
    INTERNAL_SERVICE_AUTH_SECRET: z.string().default(localInternalServiceSecret),
    INTERNAL_REQUEST_TIMEOUT_MS: positiveMilliseconds.max(10_000).default(2_000),
    REALTIME_TICKET_TTL_SECONDS: positiveSeconds.max(60).default(30),
    TRADER_ACCESS_TTL_SECONDS: positiveSeconds.default(900),
    TRADER_SESSION_TTL_SECONDS: positiveSeconds.default(2_592_000),
    ADMIN_ACCESS_TTL_SECONDS: positiveSeconds.default(300),
    SUPPORT_ACCESS_TTL_SECONDS: positiveSeconds.default(600),
    ADMIN_SESSION_TTL_SECONDS: positiveSeconds.default(28_800),
    SUPPORT_SESSION_TTL_SECONDS: positiveSeconds.default(43_200),
    ADMIN_IDLE_TTL_SECONDS: positiveSeconds.default(900),
    ADMIN_PREAUTH_TTL_SECONDS: positiveSeconds.default(300),
    LOCAL_ADMIN_PASSWORD_ONLY_ID: z.string().uuid().optional(),
    ADMIN_REAUTH_TTL_SECONDS: positiveSeconds.default(300),
    ADMIN_MAX_ACTIVE_SESSIONS: z.coerce.number().int().positive().max(10).default(2),
    ADMIN_TOTP_PERIOD_SECONDS: positiveSeconds.default(30),
    ADMIN_TOTP_DRIFT_STEPS: z.coerce.number().int().min(0).max(2).default(1),
    EMAIL_VERIFICATION_TTL_SECONDS: positiveSeconds.default(86_400),
    PASSWORD_RESET_TTL_SECONDS: positiveSeconds.default(3_600),
    AUTH_EMAIL_PROVIDER: z.enum(["disabled", "resend"]).default("disabled"),
    AUTH_EMAIL_FROM: z.string().email().optional(),
    RESEND_API_KEY: z.string().trim().min(1).optional(),
    AUTH_EMAIL_TIMEOUT_MS: positiveMilliseconds.max(10_000).default(5_000),
    AUTH_EMAIL_ENCRYPTION_KEY_BASE64: z.string().optional(),
    TRADER_APP_ORIGIN: publicOriginSchema.optional(),
    ADMIN_APP_ORIGIN: publicOriginSchema.optional(),
    SUPPORT_APP_ORIGIN: publicOriginSchema.optional(),
    COOKIE_SECURE: z.enum(["true", "false"]).optional(),
    CSRF_COOKIE_NAME: z.string().min(1).default("pf_csrf"),
    ARGON2_MEMORY_KIB: z.coerce.number().int().min(19_456).default(19_456),
    ARGON2_TIME_COST: z.coerce.number().int().min(2).default(2),
    ARGON2_PARALLELISM: z.coerce.number().int().min(1).max(16).default(1),
    ADMIN_TOTP_ENCRYPTION_KEY: z.string().default(localTotpEncryptionKey),
    /** S-15: id stored with admin TOTP seeds encrypted by the current key; old ids stay readable. */
    ADMIN_TOTP_ENCRYPTION_KEY_ID: dataKeyIdSchema.default("k1"),
    ADMIN_TOTP_PREVIOUS_KEYS: z.string().optional(),
    AUTH_RATE_LIMIT_WINDOW_SECONDS: positiveSeconds.default(60),
    AUTH_RATE_LIMIT_MAX_ATTEMPTS: z.coerce.number().int().positive().default(10),
    // S-07: per-IP budget, wider than the per-account one because traders can share an address.
    AUTH_RATE_LIMIT_IP_MAX_ATTEMPTS: z.coerce.number().int().positive().default(60),
    BIQUOTE_BASE_URL: urlSchema.optional(),
    BIQUOTE_HISTORY_REQUEST_TIMEOUT_MS: positiveMilliseconds.max(10_000).default(5_000),
    TRADING_HISTORY_RATE_LIMIT_WINDOW_SECONDS: positiveSeconds.default(60),
    TRADING_HISTORY_RATE_LIMIT_MAX_ATTEMPTS: z.coerce.number().int().positive().default(60),
    // S-03: no default outside local/test; deployments name their provider explicitly.
    PAYMENT_PROVIDER: z
      .enum(["mock", "nowpayments"], {
        error: (issue) =>
          issue.input === "plisio"
            ? "PAYMENT_PROVIDER=plisio is retired; NOWPayments replaced it, use nowpayments"
            : "PAYMENT_PROVIDER must be mock or nowpayments",
      })
      .optional(),
    MOCK_PAYMENT_CALLBACK_SECRET: z.string().optional(),
    NOWPAYMENTS_API_BASE_URL: urlSchema.default(NOWPAYMENTS_PRODUCTION_API_URL),
    NOWPAYMENTS_API_KEY: z.string().trim().min(16).optional(),
    NOWPAYMENTS_IPN_SECRET: z.string().trim().min(16).optional(),
    // Optional pin. Unset verifies every known canonicalization profile (NP-R1).
    NOWPAYMENTS_IPN_SIGNATURE_PROFILE: z.enum(NOWPAYMENTS_IPN_SIGNATURE_PROFILES).optional(),
    // Optional JWT credentials for missed-IPN recovery (payment listing). Both or neither.
    NOWPAYMENTS_AUTH_EMAIL: z.string().trim().min(3).optional(),
    NOWPAYMENTS_AUTH_PASSWORD: z.string().min(1).optional(),
    NOWPAYMENTS_IPN_CALLBACK_URL: urlSchema.optional(),
    NOWPAYMENTS_SUCCESS_URL: urlSchema.optional(),
    NOWPAYMENTS_CANCEL_URL: urlSchema.optional(),
    NOWPAYMENTS_PARTIALLY_PAID_URL: urlSchema.optional(),
    // The only gate on new invoices; ingestion and reconciliation never depend on it.
    NOWPAYMENTS_CREATE_ENABLED: z.enum(["true", "false"]).default("false"),
    NOWPAYMENTS_PAY_CURRENCIES: z.string().optional(),
    NOWPAYMENTS_CHECKOUT_TTL_MINUTES: z.coerce.number().int().min(15).max(10_080).default(60),
    NOWPAYMENTS_REQUEST_TIMEOUT_MS: positiveMilliseconds.max(10_000).default(8_000),
    NOWPAYMENTS_MAX_RESPONSE_BYTES: z.coerce
      .number()
      .int()
      .min(1_024)
      .max(8_388_608)
      .default(1_048_576),
    NOWPAYMENTS_FIXED_RATE: z.enum(["true", "false"]).default("true"),
    NOWPAYMENTS_FEE_PAID_BY_USER: z.enum(["true", "false"]).default("false"),
    NOWPAYMENTS_LATE_WATCH_HOURS: z.coerce.number().int().min(1).max(8_760).default(168),
    PAYMENT_RECONCILIATION_BATCH_SIZE: z.coerce.number().int().positive().max(100).default(25),
    PAYMENT_RECONCILIATION_STALE_SECONDS: positiveSeconds.default(120),
    PAYMENT_RECONCILIATION_CLAIM_TTL_SECONDS: positiveSeconds.default(300),
    // Consecutive failures per payment (a successful observation resets the count).
    PAYMENT_RECONCILIATION_MAX_CONSECUTIVE_FAILURES: z.coerce
      .number()
      .int()
      .positive()
      .max(100)
      .default(12),
    PAYMENT_RECONCILIATION_PENDING_POLL_SECONDS: positiveSeconds.default(60),
    PAYMENT_RECONCILIATION_BASE_BACKOFF_SECONDS: positiveSeconds.default(60),
    KYC_DATA_ENCRYPTION_KEY_BASE64: z
      .string()
      .default(LOCAL_ONLY_SECRETS.KYC_DATA_ENCRYPTION_KEY_BASE64),
    KYC_DATA_ENCRYPTION_KEY_ID: dataKeyIdSchema.default("k1"),
    KYC_DATA_PREVIOUS_KEYS: z.string().optional(),
    PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64: z
      .string()
      .default(LOCAL_ONLY_SECRETS.PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64),
    PAYOUT_DESTINATION_ENCRYPTION_KEY_ID: dataKeyIdSchema.default("k1"),
    PAYOUT_DESTINATION_PREVIOUS_KEYS: z.string().optional(),
    /** F-01 (D-37): HMAC key of the identity-linkage blind indexes; rotating it rebuilds them. */
    IDENTITY_LINKAGE_HMAC_KEY_BASE64: z
      .string()
      .default(LOCAL_ONLY_SECRETS.IDENTITY_LINKAGE_HMAC_KEY_BASE64),
    KYC_PRIVATE_STORAGE_ROOT: z.string().trim().min(1).optional(),
    /** L-02 (D-46): AES-256-GCM key of the DSAR export ZIPs at rest; never the KYC or payout key. */
    DSAR_EXPORT_ENCRYPTION_KEY_BASE64: z
      .string()
      .default(LOCAL_ONLY_SECRETS.DSAR_EXPORT_ENCRYPTION_KEY_BASE64),
    DSAR_EXPORT_ENCRYPTION_KEY_ID: dataKeyIdSchema.default("k1"),
    DSAR_EXPORT_PREVIOUS_KEYS: z.string().optional(),
    DSAR_EXPORT_STORAGE_ROOT: z.string().trim().min(1).optional(),
    // F-03 (D-42): how payout release checks sanctions/PEP screening. Unset = `manual` (the founder's
    // recorded attestation) everywhere except local/test, where it is the pass-through `stub`.
    SANCTIONS_SCREENING_ADAPTER: z.enum(["manual", "stub"]).optional(),
    ...payoutChainEnvironment,
  })
  .superRefine((value, context) => {
    if (
      value.LOCAL_ADMIN_PASSWORD_ONLY_ID !== undefined &&
      (value.APP_ENV !== "local" ||
        value.NODE_ENV !== "development" ||
        !["localhost", "127.0.0.1", "[::1]"].includes(new URL(value.DATABASE_URL).hostname))
    ) {
      context.addIssue({
        code: "custom",
        path: ["LOCAL_ADMIN_PASSWORD_ONLY_ID"],
        message: "Password-only Admin login requires local development and a loopback database",
      });
    }
    const traderKey = decodeCanonicalBase64(value.TRADER_JWT_SECRET);
    const adminKey = decodeCanonicalBase64(value.ADMIN_JWT_SECRET);
    const supportKey = decodeCanonicalBase64(value.SUPPORT_JWT_SECRET);
    const encryptionKey = decodeCanonicalBase64(value.ADMIN_TOTP_ENCRYPTION_KEY);
    const internalServiceKey = decodeCanonicalBase64(value.INTERNAL_SERVICE_AUTH_SECRET);
    if (
      traderKey === null ||
      traderKey.length < 32 ||
      isObviousWeakKey(value.TRADER_JWT_SECRET, traderKey)
    ) {
      context.addIssue({
        code: "custom",
        path: ["TRADER_JWT_SECRET"],
        message: "Trader JWT secret must be canonical base64 with at least 32 strong bytes",
      });
    }
    if (
      adminKey === null ||
      adminKey.length < 32 ||
      isObviousWeakKey(value.ADMIN_JWT_SECRET, adminKey)
    ) {
      context.addIssue({
        code: "custom",
        path: ["ADMIN_JWT_SECRET"],
        message: "Admin JWT secret must be canonical base64 with at least 32 strong bytes",
      });
    }
    if (
      supportKey === null ||
      supportKey.length < 32 ||
      isObviousWeakKey(value.SUPPORT_JWT_SECRET, supportKey)
    ) {
      context.addIssue({
        code: "custom",
        path: ["SUPPORT_JWT_SECRET"],
        message: "Support JWT secret must be canonical base64 with at least 32 strong bytes",
      });
    }
    if (traderKey !== null && adminKey !== null && traderKey.equals(adminKey)) {
      context.addIssue({
        code: "custom",
        path: ["ADMIN_JWT_SECRET"],
        message: "Trader, Admin and Support JWT secrets must be pairwise distinct",
      });
    }
    if (
      supportKey !== null &&
      ((traderKey !== null && traderKey.equals(supportKey)) ||
        (adminKey !== null && adminKey.equals(supportKey)))
    ) {
      context.addIssue({
        code: "custom",
        path: ["SUPPORT_JWT_SECRET"],
        message: "Trader, Admin and Support JWT secrets must be pairwise distinct",
      });
    }
    if (
      encryptionKey === null ||
      encryptionKey.length !== 32 ||
      isObviousWeakKey(value.ADMIN_TOTP_ENCRYPTION_KEY, encryptionKey)
    ) {
      context.addIssue({
        code: "custom",
        path: ["ADMIN_TOTP_ENCRYPTION_KEY"],
        message: "Admin TOTP encryption key must be canonical base64 with 32 strong bytes",
      });
    }
    if (internalServiceSecretIsWeak(value.INTERNAL_SERVICE_AUTH_SECRET, internalServiceKey)) {
      context.addIssue({
        code: "custom",
        path: ["INTERNAL_SERVICE_AUTH_SECRET"],
        message: "Internal service secret must be canonical base64 with at least 32 strong bytes",
      });
    }
    if (value.TRADER_JWT_AUDIENCE === value.ADMIN_JWT_AUDIENCE) {
      context.addIssue({
        code: "custom",
        path: ["ADMIN_JWT_AUDIENCE"],
        message: "Trader, Admin and Support JWT audiences must be pairwise distinct",
      });
    }
    if (
      value.SUPPORT_JWT_AUDIENCE === value.TRADER_JWT_AUDIENCE ||
      value.SUPPORT_JWT_AUDIENCE === value.ADMIN_JWT_AUDIENCE
    ) {
      context.addIssue({
        code: "custom",
        path: ["SUPPORT_JWT_AUDIENCE"],
        message: "Trader, Admin and Support JWT audiences must be pairwise distinct",
      });
    }
    if (value.APP_ENV === "production" && value.COOKIE_SECURE === "false") {
      context.addIssue({
        code: "custom",
        path: ["COOKIE_SECURE"],
        message: "Production authentication cookies must be Secure",
      });
    }
    // Per-IP rate limits key on request.ip; behind Caddy without trust proxy every client would
    // share the proxy's address and one bucket. Deployments must state the hop count (0 = none).
    if (
      value.APP_ENV !== "local" &&
      value.APP_ENV !== "test" &&
      value.TRUSTED_PROXY_HOPS === undefined
    ) {
      context.addIssue({
        code: "custom",
        path: ["TRUSTED_PROXY_HOPS"],
        message:
          "Set TRUSTED_PROXY_HOPS outside local/test (the number of proxies in front of the API, 0 for none)",
      });
    }
    if (
      (value.APP_ENV === "staging" || value.APP_ENV === "production") &&
      value.AUTH_EMAIL_PROVIDER !== "resend"
    ) {
      context.addIssue({
        code: "custom",
        path: ["AUTH_EMAIL_PROVIDER"],
        message: "Staging and production require auth email delivery",
      });
    }
    if (value.AUTH_EMAIL_PROVIDER === "resend") {
      if (value.AUTH_EMAIL_FROM === undefined) {
        context.addIssue({
          code: "custom",
          path: ["AUTH_EMAIL_FROM"],
          message: "Sender is required",
        });
      }
      if (value.RESEND_API_KEY === undefined) {
        context.addIssue({
          code: "custom",
          path: ["RESEND_API_KEY"],
          message: "API key is required",
        });
      }
    }
    if (
      value.AUTH_EMAIL_ENCRYPTION_KEY_BASE64 !== undefined &&
      decodeCanonicalBase64(value.AUTH_EMAIL_ENCRYPTION_KEY_BASE64)?.length !== 32
    ) {
      context.addIssue({
        code: "custom",
        path: ["AUTH_EMAIL_ENCRYPTION_KEY_BASE64"],
        message: "Auth email encryption key must be 32 canonical base64 bytes",
      });
    }
    if (
      (value.APP_ENV === "staging" || value.APP_ENV === "production") &&
      !isDedicatedAuthEmailKey(value.AUTH_EMAIL_ENCRYPTION_KEY_BASE64)
    ) {
      context.addIssue({
        code: "custom",
        path: ["AUTH_EMAIL_ENCRYPTION_KEY_BASE64"],
        message: "Staging and production require a dedicated auth email encryption key",
      });
    }
    if (value.APP_ENV === "staging" || value.APP_ENV === "production") {
      for (const field of [
        "TRADER_APP_ORIGIN",
        "ADMIN_APP_ORIGIN",
        "SUPPORT_APP_ORIGIN",
      ] as const) {
        const origin = value[field];
        if (origin === undefined || !origin.startsWith("https://")) {
          context.addIssue({
            code: "custom",
            path: [field],
            message: "Staging and production require an explicit HTTPS app origin",
          });
        }
      }
      const corsOrigins = value.CORS_ALLOWED_ORIGINS.split(",").map((origin) => origin.trim());
      for (const field of [
        "TRADER_APP_ORIGIN",
        "ADMIN_APP_ORIGIN",
        "SUPPORT_APP_ORIGIN",
      ] as const) {
        if (value[field] !== undefined && !corsOrigins.includes(value[field])) {
          context.addIssue({
            code: "custom",
            path: ["CORS_ALLOWED_ORIGINS"],
            message: `${field} must be allowed for browser mutations`,
          });
        }
      }
    }
    if (value.APP_ENV === "production" && value.BROKER_TIME_ZONE === undefined) {
      context.addIssue({
        code: "custom",
        path: ["BROKER_TIME_ZONE"],
        message: "Production requires an explicit broker IANA timezone",
      });
    }
    if (value.APP_ENV === "production" && value.BIQUOTE_BASE_URL === undefined) {
      context.addIssue({
        code: "custom",
        path: ["BIQUOTE_BASE_URL"],
        message: "Production requires an explicit BiQuote history URL",
      });
    }
    if (value.BROKER_TIME_ZONE !== undefined) {
      try {
        new Intl.DateTimeFormat("en-US", { timeZone: value.BROKER_TIME_ZONE }).format(new Date(0));
      } catch {
        context.addIssue({
          code: "custom",
          path: ["BROKER_TIME_ZONE"],
          message: "Broker timezone must be a valid IANA timezone",
        });
      }
    }
    if (
      !allowsLocalSecrets(value.APP_ENV) &&
      [
        value.TRADER_JWT_SECRET,
        value.ADMIN_JWT_SECRET,
        value.SUPPORT_JWT_SECRET,
        value.ADMIN_TOTP_ENCRYPTION_KEY,
      ].some(isKnownPlaceholderSecret)
    ) {
      context.addIssue({
        code: "custom",
        path: ["authentication"],
        message: "Authentication secrets must be explicitly configured outside local and test",
      });
    }
    if (
      (!allowsLocalSecrets(value.APP_ENV) &&
        isKnownPlaceholderSecret(value.INTERNAL_SERVICE_AUTH_SECRET)) ||
      (value.APP_ENV === "production" && value.ENGINE_INTERNAL_URL === localEngineInternalUrl)
    ) {
      context.addIssue({
        code: "custom",
        path: ["internalServices"],
        message:
          "Internal service authentication (outside local/test) and production routing must be explicit",
      });
    }
    if (!allowsLocalSecrets(value.APP_ENV) && (value.PAYMENT_PROVIDER ?? "mock") === "mock") {
      context.addIssue({
        code: "custom",
        path: ["PAYMENT_PROVIDER"],
        message:
          "Outside local and test a real payment provider must be named; mock is never allowed",
      });
    }
    // The mock signs callbacks with a random per-process secret unless a local/test harness
    // supplies its own; the historical public constant is never accepted.
    if (
      value.MOCK_PAYMENT_CALLBACK_SECRET !== undefined &&
      (!allowsLocalSecrets(value.APP_ENV) ||
        value.MOCK_PAYMENT_CALLBACK_SECRET.length < 32 ||
        value.MOCK_PAYMENT_CALLBACK_SECRET === PUBLIC_MOCK_CALLBACK_SECRET)
    ) {
      context.addIssue({
        code: "custom",
        path: ["MOCK_PAYMENT_CALLBACK_SECRET"],
        message: "A mock callback secret must be a private value of at least 32 characters",
      });
    }
    checkNowPayments(context, value);
    checkDataKeyring(
      context,
      value.APP_ENV,
      "KYC_DATA_ENCRYPTION_KEY_BASE64",
      { id: value.KYC_DATA_ENCRYPTION_KEY_ID, keyBase64: value.KYC_DATA_ENCRYPTION_KEY_BASE64 },
      "KYC_DATA_PREVIOUS_KEYS",
      value.KYC_DATA_PREVIOUS_KEYS,
    );
    checkDataKeyring(
      context,
      value.APP_ENV,
      "PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64",
      {
        id: value.PAYOUT_DESTINATION_ENCRYPTION_KEY_ID,
        keyBase64: value.PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64,
      },
      "PAYOUT_DESTINATION_PREVIOUS_KEYS",
      value.PAYOUT_DESTINATION_PREVIOUS_KEYS,
    );
    if (value.KYC_DATA_ENCRYPTION_KEY_BASE64 === value.PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64) {
      context.addIssue({
        code: "custom",
        path: ["PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64"],
        message: "KYC and payout-destination keys must be distinct",
      });
    }
    checkDataKeyring(
      context,
      value.APP_ENV,
      "DSAR_EXPORT_ENCRYPTION_KEY_BASE64",
      {
        id: value.DSAR_EXPORT_ENCRYPTION_KEY_ID,
        keyBase64: value.DSAR_EXPORT_ENCRYPTION_KEY_BASE64,
      },
      "DSAR_EXPORT_PREVIOUS_KEYS",
      value.DSAR_EXPORT_PREVIOUS_KEYS,
    );
    if (
      value.DSAR_EXPORT_ENCRYPTION_KEY_BASE64 === value.KYC_DATA_ENCRYPTION_KEY_BASE64 ||
      value.DSAR_EXPORT_ENCRYPTION_KEY_BASE64 === value.PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64
    ) {
      context.addIssue({
        code: "custom",
        path: ["DSAR_EXPORT_ENCRYPTION_KEY_BASE64"],
        message: "The DSAR export key must be distinct from the KYC and payout-destination keys",
      });
    }
    // S-15: the admin TOTP keyring. The current key keeps its own checks above (strength,
    // placeholder) and below (entropy); this adds the key id, the previous keys and uniqueness.
    checkDataKeyring(
      context,
      value.APP_ENV,
      "ADMIN_TOTP_ENCRYPTION_KEY",
      { id: value.ADMIN_TOTP_ENCRYPTION_KEY_ID, keyBase64: value.ADMIN_TOTP_ENCRYPTION_KEY },
      "ADMIN_TOTP_PREVIOUS_KEYS",
      value.ADMIN_TOTP_PREVIOUS_KEYS,
      { currentValidatedElsewhere: true },
    );
    const dataKeyMaterial = new Set([
      value.KYC_DATA_ENCRYPTION_KEY_BASE64,
      value.PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64,
      value.DSAR_EXPORT_ENCRYPTION_KEY_BASE64,
      value.IDENTITY_LINKAGE_HMAC_KEY_BASE64,
      ...[
        value.KYC_DATA_PREVIOUS_KEYS,
        value.PAYOUT_DESTINATION_PREVIOUS_KEYS,
        value.DSAR_EXPORT_PREVIOUS_KEYS,
      ].flatMap((raw) => (parsePreviousDataKeys(raw) ?? []).map((key) => key.keyBase64)),
    ]);
    for (const [path, keyBase64] of [
      ["ADMIN_TOTP_ENCRYPTION_KEY", value.ADMIN_TOTP_ENCRYPTION_KEY],
      ...(parsePreviousDataKeys(value.ADMIN_TOTP_PREVIOUS_KEYS) ?? []).map(
        (key) => ["ADMIN_TOTP_PREVIOUS_KEYS", key.keyBase64] as const,
      ),
    ] as const) {
      if (dataKeyMaterial.has(keyBase64)) {
        context.addIssue({
          code: "custom",
          path: [path],
          message:
            "Admin TOTP keys must be distinct from the KYC, payout, DSAR and identity-linkage keys",
        });
      }
    }
    const identityLinkageKey = decodeCanonicalBase64(value.IDENTITY_LINKAGE_HMAC_KEY_BASE64);
    if (
      identityLinkageKey === null ||
      identityLinkageKey.length !== 32 ||
      isObviousWeakKey(value.IDENTITY_LINKAGE_HMAC_KEY_BASE64, identityLinkageKey)
    ) {
      context.addIssue({
        code: "custom",
        path: ["IDENTITY_LINKAGE_HMAC_KEY_BASE64"],
        message: "Identity-linkage HMAC key must be canonical base64 with exactly 32 strong bytes",
      });
    } else if (
      value.IDENTITY_LINKAGE_HMAC_KEY_BASE64 === value.KYC_DATA_ENCRYPTION_KEY_BASE64 ||
      value.IDENTITY_LINKAGE_HMAC_KEY_BASE64 === value.PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64 ||
      value.IDENTITY_LINKAGE_HMAC_KEY_BASE64 === value.DSAR_EXPORT_ENCRYPTION_KEY_BASE64
    ) {
      context.addIssue({
        code: "custom",
        path: ["IDENTITY_LINKAGE_HMAC_KEY_BASE64"],
        message: "The identity-linkage HMAC key must not reuse an encryption key",
      });
    } else if (
      !allowsLocalSecrets(value.APP_ENV) &&
      value.IDENTITY_LINKAGE_HMAC_KEY_BASE64 === LOCAL_ONLY_SECRETS.IDENTITY_LINKAGE_HMAC_KEY_BASE64
    ) {
      context.addIssue({
        code: "custom",
        path: ["IDENTITY_LINKAGE_HMAC_KEY_BASE64"],
        message: "Identity-linkage HMAC key must be explicitly configured outside local and test",
      });
    }
    if (
      !allowsLocalSecrets(value.APP_ENV) &&
      (value.KYC_PRIVATE_STORAGE_ROOT === undefined ||
        !path.isAbsolute(value.KYC_PRIVATE_STORAGE_ROOT))
    ) {
      context.addIssue({
        code: "custom",
        path: ["KYC_PRIVATE_STORAGE_ROOT"],
        message: "KYC private storage needs an explicit absolute path outside local and test",
      });
    }
    if (
      !allowsLocalSecrets(value.APP_ENV) &&
      (value.DSAR_EXPORT_STORAGE_ROOT === undefined ||
        !path.isAbsolute(value.DSAR_EXPORT_STORAGE_ROOT))
    ) {
      context.addIssue({
        code: "custom",
        path: ["DSAR_EXPORT_STORAGE_ROOT"],
        message: "DSAR export storage needs an explicit absolute path outside local and test",
      });
    }
    requireSecureErrorTracking(context, value);
    if (!allowsLocalSecrets(value.APP_ENV)) {
      for (const field of PAYOUT_CHAIN_URL_FIELDS) {
        if (!value[field].startsWith("https://"))
          context.addIssue({
            code: "custom",
            path: [field],
            message: "Staging and production chain data sources must use HTTPS",
          });
      }
    }
    // P-06: without a firm wallet the chain verifier skips the sender test, so a transfer from any
    // address to the trader could prove a payout. Every rail is always offered (D-05), so production
    // needs all four. The address format is checked at API start (PayoutFirmWalletStartupCheck).
    if (value.APP_ENV === "production") {
      for (const field of PAYOUT_FIRM_WALLET_FIELDS) {
        if (value[field] === undefined)
          context.addIssue({
            code: "custom",
            path: [field],
            message: "Production requires the firm wallet of every payout rail",
          });
      }
    }
    if ((value.PORT ?? value.API_PORT) === value.API_METRICS_PORT) {
      context.addIssue({
        code: "custom",
        path: ["API_METRICS_PORT"],
        message: "The internal metrics listener needs its own port, distinct from the API port",
      });
    }
    requireDeploymentEntropy(context, value.APP_ENV, [
      ["TRADER_JWT_SECRET", value.TRADER_JWT_SECRET, traderKey],
      ["ADMIN_JWT_SECRET", value.ADMIN_JWT_SECRET, adminKey],
      ["SUPPORT_JWT_SECRET", value.SUPPORT_JWT_SECRET, supportKey],
      ["ADMIN_TOTP_ENCRYPTION_KEY", value.ADMIN_TOTP_ENCRYPTION_KEY, encryptionKey],
      ["INTERNAL_SERVICE_AUTH_SECRET", value.INTERNAL_SERVICE_AUTH_SECRET, internalServiceKey],
      [
        "IDENTITY_LINKAGE_HMAC_KEY_BASE64",
        value.IDENTITY_LINKAGE_HMAC_KEY_BASE64,
        identityLinkageKey,
      ],
    ]);
  });

const engineEnvironmentSchema = infrastructureEnvironmentSchema
  .extend({
    ENGINE_DATABASE_POOL_MAX: z.coerce.number().int().min(3).max(64).default(8),
    PORT: portSchema.optional(),
    ENGINE_PORT: portSchema.default(LOCAL_PORTS.engine),
    ENGINE_METRICS_PORT: portSchema.default(LOCAL_PORTS.engineMetrics),
    ENGINE_INSTANCE_ID: z.string().trim().min(1).default("engine-local"),
    UTC_RISK_RECOVERY_CONCURRENCY: z.coerce.number().int().min(1).max(32).default(4),
    ENGINE_OWNERSHIP_MODE: z.literal("SINGLE").default("SINGLE"),
    BROKER_TIME_ZONE: z.string().trim().min(1).optional(),
    TRADER_JWT_SECRET: z.string().default(localTraderSecret),
    AUTH_JWT_ISSUER: z.string().min(1).default("propfirm-v2"),
    TRADER_JWT_AUDIENCE: z.string().min(1).default("propfirm-v2-trader"),
    CORS_ALLOWED_ORIGINS: z
      .string()
      .default("http://localhost:3000,http://localhost:3001,http://localhost:3002"),
    API_INTERNAL_URL: urlSchema.default(localApiInternalUrl),
    INTERNAL_SERVICE_AUTH_SECRET: z.string().default(localInternalServiceSecret),
    INTERNAL_REQUEST_TIMEOUT_MS: positiveMilliseconds.max(10_000).default(2_000),
    REALTIME_AUTH_TIMEOUT_MS: positiveMilliseconds.default(5_000),
    REALTIME_HEARTBEAT_INTERVAL_MS: positiveMilliseconds.default(30_000),
    REALTIME_MAX_INBOUND_BYTES: z.coerce.number().int().positive().max(1_048_576).default(16_384),
    REALTIME_MAX_BUFFERED_BYTES: z.coerce
      .number()
      .int()
      .positive()
      .max(67_108_864)
      .default(1_048_576),
    REALTIME_MAX_CRITICAL_QUEUE_BYTES: z.coerce
      .number()
      .int()
      .positive()
      .max(16_777_216)
      .default(262_144),
    REALTIME_MAX_CRITICAL_FRAMES: z.coerce.number().int().positive().max(1_024).default(64),
    REALTIME_MAX_LOSSY_FRAMES: z.coerce.number().int().positive().max(1_024).default(64),
    EXECUTION_SPREAD_MARKUP_POINTS: positiveDecimalString.default("0"),
    EXECUTION_ADVERSE_SLIPPAGE_POINTS: positiveDecimalString.default("0"),
    EXECUTION_COMMISSION: positiveDecimalString.default("0"),
    MARKET_DATA_PROVIDER: z.enum(["mock", "biquote"]).optional(),
    MARKET_DATA_HARNESS_INGEST: z.enum(["true", "false"]).default("false"),
    MARKET_DATA_SYMBOLS: z.string().default(defaultMarketDataSymbols),
    BIQUOTE_HUB_URL: urlSchema.default("https://biquote.io/hubs/tick"),
    BIQUOTE_BASE_URL: urlSchema.default("https://biquote.io"),
    MARKET_DATA_STALE_FOREX_MS: positiveMilliseconds.default(30_000),
    MARKET_DATA_STALE_METAL_MS: positiveMilliseconds.default(30_000),
    MARKET_DATA_STALE_INDEX_MS: positiveMilliseconds.default(30_000),
    MARKET_DATA_FUTURE_TOLERANCE_MS: positiveMilliseconds.default(5_000),
    MARKET_DATA_INITIAL_RETRY_MS: positiveMilliseconds.default(1_000),
    MARKET_DATA_MAX_RETRY_MS: positiveMilliseconds.default(30_000),
    MARKET_DATA_MAX_SPREAD_BPS: positiveDecimalString.default("100"),
    MARKET_DATA_MAX_JUMP_BPS: positiveDecimalString.default("1000"),
  })
  .superRefine((value, context) => {
    const traderKey = decodeCanonicalBase64(value.TRADER_JWT_SECRET);
    const internalServiceKey = decodeCanonicalBase64(value.INTERNAL_SERVICE_AUTH_SECRET);
    if (
      traderKey === null ||
      traderKey.length < 32 ||
      isObviousWeakKey(value.TRADER_JWT_SECRET, traderKey)
    ) {
      context.addIssue({
        code: "custom",
        path: ["TRADER_JWT_SECRET"],
        message: "Trader JWT secret must be canonical base64 with at least 32 strong bytes",
      });
    }
    if (!allowsLocalSecrets(value.APP_ENV) && isKnownPlaceholderSecret(value.TRADER_JWT_SECRET)) {
      context.addIssue({
        code: "custom",
        path: ["TRADER_JWT_SECRET"],
        message: "Trader JWT secret must be explicitly configured outside local and test",
      });
    }
    if (internalServiceSecretIsWeak(value.INTERNAL_SERVICE_AUTH_SECRET, internalServiceKey)) {
      context.addIssue({
        code: "custom",
        path: ["INTERNAL_SERVICE_AUTH_SECRET"],
        message: "Internal service secret must be canonical base64 with at least 32 strong bytes",
      });
    }
    if (
      (!allowsLocalSecrets(value.APP_ENV) &&
        isKnownPlaceholderSecret(value.INTERNAL_SERVICE_AUTH_SECRET)) ||
      (value.APP_ENV === "production" && value.API_INTERNAL_URL === localApiInternalUrl)
    ) {
      context.addIssue({
        code: "custom",
        path: ["internalServices"],
        message:
          "Internal service authentication (outside local/test) and production routing must be explicit",
      });
    }
    if (value.APP_ENV === "production" && value.ENGINE_INSTANCE_ID === "engine-local") {
      context.addIssue({
        code: "custom",
        path: ["ENGINE_INSTANCE_ID"],
        message: "Production requires an explicit Engine instance identity",
      });
    }
    if (value.APP_ENV === "production" && value.BROKER_TIME_ZONE === undefined) {
      context.addIssue({
        code: "custom",
        path: ["BROKER_TIME_ZONE"],
        message: "Production requires an explicit broker IANA timezone",
      });
    }
    if (value.BROKER_TIME_ZONE !== undefined) {
      try {
        new Intl.DateTimeFormat("en-US", { timeZone: value.BROKER_TIME_ZONE }).format(new Date(0));
      } catch {
        context.addIssue({
          code: "custom",
          path: ["BROKER_TIME_ZONE"],
          message: "Broker timezone must be a valid IANA timezone",
        });
      }
    }
    if (
      (value.APP_ENV === "staging" || value.APP_ENV === "production") &&
      value.MARKET_DATA_PROVIDER === undefined
    ) {
      context.addIssue({
        code: "custom",
        path: ["MARKET_DATA_PROVIDER"],
        message: "Staging and production require an explicit market-data provider",
      });
    }
    if (value.APP_ENV === "production" && value.MARKET_DATA_PROVIDER === "mock") {
      context.addIssue({
        code: "custom",
        path: ["MARKET_DATA_PROVIDER"],
        message: "Production cannot use the mock market-data provider",
      });
    }
    if (
      value.MARKET_DATA_HARNESS_INGEST === "true" &&
      ((value.APP_ENV !== "local" && value.APP_ENV !== "test") ||
        (value.MARKET_DATA_PROVIDER ?? "mock") !== "mock")
    ) {
      context.addIssue({
        code: "custom",
        path: ["MARKET_DATA_HARNESS_INGEST"],
        message: "Harness tick ingest is only available locally or in test with the mock provider",
      });
    }
    const configuredSymbols = value.MARKET_DATA_SYMBOLS.split(",").map((symbol) => symbol.trim());
    if (
      configuredSymbols.length === 0 ||
      configuredSymbols.some(
        (symbol) => symbol.length === 0 || !launchMarketDataSymbolSet.has(symbol),
      ) ||
      new Set(configuredSymbols).size !== configuredSymbols.length
    ) {
      context.addIssue({
        code: "custom",
        path: ["MARKET_DATA_SYMBOLS"],
        message: "Market-data symbols must be a unique subset of the launch registry",
      });
    }
    if (value.MARKET_DATA_INITIAL_RETRY_MS > value.MARKET_DATA_MAX_RETRY_MS) {
      context.addIssue({
        code: "custom",
        path: ["MARKET_DATA_INITIAL_RETRY_MS"],
        message: "Initial retry delay cannot exceed the maximum retry delay",
      });
    }
    requireSecureErrorTracking(context, value);
    if ((value.PORT ?? value.ENGINE_PORT) === value.ENGINE_METRICS_PORT) {
      context.addIssue({
        code: "custom",
        path: ["ENGINE_METRICS_PORT"],
        message: "The internal metrics listener needs its own port, distinct from the Engine port",
      });
    }
    requireDeploymentEntropy(context, value.APP_ENV, [
      ["TRADER_JWT_SECRET", value.TRADER_JWT_SECRET, traderKey],
      ["INTERNAL_SERVICE_AUTH_SECRET", value.INTERNAL_SERVICE_AUTH_SECRET, internalServiceKey],
    ]);
  });

const workerEnvironmentSchema = infrastructureEnvironmentSchema
  .extend({
    WORKER_DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(64).default(2),
    WORKER_HEALTH_PORT: portSchema.default(LOCAL_PORTS.workerHealth),
    // R-03: how long a stopping Worker waits for in-flight jobs. Keep it below the compose
    // stop_grace_period (30 s) so the Worker closes its pool itself instead of being killed.
    WORKER_SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(120_000).default(20_000),
    // R-05: /health reports unhealthy when the WORKER_PROCESS heartbeat is older than this.
    WORKER_HEARTBEAT_MAX_AGE_SECONDS: z.coerce.number().int().min(30).max(3_600).default(60),
    API_INTERNAL_URL: urlSchema.default(localApiInternalUrl),
    INTERNAL_SERVICE_AUTH_SECRET: z.string().default(localInternalServiceSecret),
    INTERNAL_REQUEST_TIMEOUT_MS: positiveMilliseconds.max(10_000).default(2_000),
    AUTH_EMAIL_PROVIDER: z.enum(["disabled", "resend"]).default("disabled"),
    AUTH_EMAIL_FROM: z.string().email().optional(),
    RESEND_API_KEY: z.string().trim().min(1).optional(),
    AUTH_EMAIL_TIMEOUT_MS: positiveMilliseconds.max(10_000).default(5_000),
    AUTH_EMAIL_ENCRYPTION_KEY_BASE64: z.string().optional(),
    TRADER_APP_ORIGIN: publicOriginSchema.optional(),
    ADMIN_APP_ORIGIN: publicOriginSchema.optional(),
    PAYMENT_RECONCILIATION_INTERVAL_MS: positiveMilliseconds
      .min(5_000)
      .max(3_600_000)
      .default(60_000),
    // XR1-M3: deadline for the Worker's `POST /internal/payments/reconcile` call. That endpoint
    // drains the IPN inbox and then reconciles payments, each a sequential batch (API
    // PAYMENT_RECONCILIATION_BATCH_SIZE, default 25, max 100) whose rows each make one NOWPayments
    // GET bounded by NOWPAYMENTS_REQUEST_TIMEOUT_MS (default 8 s, max 10 s). Default derivation:
    // 2 steps x 25 rows x 8000 ms = 400000 ms, plus a 20000 ms margin for claims, settlement
    // transactions and coupon recovery = 420000 ms. The generic INTERNAL_REQUEST_TIMEOUT_MS
    // (2 s) is far too short for it. Raise this value if the API batch size or provider timeout
    // are raised (worst case 2 x 100 x 10000 ms = 2000000 ms, still below the 3600000 ms cap).
    PAYMENT_RECONCILE_REQUEST_TIMEOUT_MS: positiveMilliseconds
      .min(5_000)
      .max(3_600_000)
      .default(420_000),
    // P-02: how often the Worker asks the API to check paid payouts against the chain.
    PAYOUT_RECONCILIATION_INTERVAL_MS: positiveMilliseconds
      .min(5_000)
      .max(3_600_000)
      .default(60_000),
    // L-02: how often the Worker asks the API to build DSAR exports, run approved work and purge.
    PRIVACY_JOB_INTERVAL_MS: positiveMilliseconds.min(5_000).max(3_600_000).default(60_000),
  })
  .superRefine((value, context) => {
    const internalServiceKey = decodeCanonicalBase64(value.INTERNAL_SERVICE_AUTH_SECRET);
    if (internalServiceSecretIsWeak(value.INTERNAL_SERVICE_AUTH_SECRET, internalServiceKey)) {
      context.addIssue({
        code: "custom",
        path: ["INTERNAL_SERVICE_AUTH_SECRET"],
        message: "Internal service secret must be canonical base64 with at least 32 strong bytes",
      });
    }
    if (
      (!allowsLocalSecrets(value.APP_ENV) &&
        isKnownPlaceholderSecret(value.INTERNAL_SERVICE_AUTH_SECRET)) ||
      (value.APP_ENV === "production" && value.API_INTERNAL_URL === localApiInternalUrl)
    ) {
      context.addIssue({
        code: "custom",
        path: ["internalServices"],
        message:
          "Internal service authentication (outside local/test) and production routing must be explicit",
      });
    }
    requireSecureErrorTracking(context, value);
    requireDeploymentEntropy(context, value.APP_ENV, [
      ["INTERNAL_SERVICE_AUTH_SECRET", value.INTERNAL_SERVICE_AUTH_SECRET, internalServiceKey],
    ]);
    if (
      value.AUTH_EMAIL_ENCRYPTION_KEY_BASE64 !== undefined &&
      decodeCanonicalBase64(value.AUTH_EMAIL_ENCRYPTION_KEY_BASE64)?.length !== 32
    ) {
      context.addIssue({
        code: "custom",
        path: ["AUTH_EMAIL_ENCRYPTION_KEY_BASE64"],
        message: "Auth email encryption key must be 32 canonical base64 bytes",
      });
    }
    if (value.APP_ENV === "staging" || value.APP_ENV === "production") {
      if (
        value.AUTH_EMAIL_PROVIDER !== "resend" ||
        !value.AUTH_EMAIL_FROM ||
        !value.RESEND_API_KEY
      ) {
        context.addIssue({
          code: "custom",
          path: ["AUTH_EMAIL_PROVIDER"],
          message: "Staging and production workers require auth email delivery",
        });
      }
      if (!isDedicatedAuthEmailKey(value.AUTH_EMAIL_ENCRYPTION_KEY_BASE64)) {
        context.addIssue({
          code: "custom",
          path: ["AUTH_EMAIL_ENCRYPTION_KEY_BASE64"],
          message: "Staging and production workers require a dedicated auth email encryption key",
        });
      }
      for (const field of ["TRADER_APP_ORIGIN", "ADMIN_APP_ORIGIN"] as const) {
        if (!value[field]?.startsWith("https://"))
          context.addIssue({
            code: "custom",
            path: [field],
            message: "Staging and production require an explicit HTTPS app origin",
          });
      }
    }
  });

export interface RuntimeConfig {
  readonly appEnv: AppEnvironment;
  readonly nodeEnv: NodeEnvironment;
  readonly appVersion: string;
  readonly logLevel: LogLevel;
  readonly serviceName: "api" | "engine" | "worker";
}

export interface InfrastructureConfig {
  readonly database: Readonly<{ url: string; poolMax: number }>;
  readonly redis: Readonly<{ url: string }>;
  /** O-01 / R-02: error tracking (off when `sentryDsn` is null) and the crash-flush bound. */
  readonly observability: Readonly<{
    sentryDsn: string | null;
    release: string;
    environment: AppEnvironment;
    crashFlushTimeoutMilliseconds: number;
  }>;
}

export interface DataKeyring {
  readonly current: Readonly<{ id: string; keyBase64: string }>;
  readonly previous: readonly Readonly<{ id: string; keyBase64: string }>[];
}

export interface ApiConfig extends RuntimeConfig, InfrastructureConfig {
  readonly serviceName: "api";
  readonly port: number;
  /** O-01: internal-only Prometheus listener (never published, never proxied by the edge). */
  readonly metricsPort: number;
  readonly trustedProxyHops: number;
  readonly brokerTimeZone: string;
  readonly corsAllowedOrigins: readonly string[];
  readonly cookies: Readonly<{ secure: boolean; csrfCookieName: string }>;
  readonly internal: Readonly<{
    engineBaseUrl: string;
    authSecret: string;
    requestTimeoutMilliseconds: number;
  }>;
  readonly realtime: Readonly<{ ticketTtlSeconds: number }>;
  /** S-02 / A-02: field-encryption keyrings (current key encrypts; previous keys only decrypt). */
  readonly dataProtection: Readonly<{
    kyc: Readonly<{ keyring: DataKeyring; storageRoot: string }>;
    payoutDestination: Readonly<{ keyring: DataKeyring }>;
    /** L-02 (D-46): DSAR export ZIPs are encrypted at rest with this keyring under this root. */
    dsarExport: Readonly<{ keyring: DataKeyring; storageRoot: string }>;
    /** F-01: HMAC key for the identity-linkage blind indexes (never an encryption key). */
    identityLinkage: Readonly<{ hmacKeyBase64: string }>;
  }>;
  /** F-03 (D-42): sanctions/PEP screening mode for payout release; the stub fails closed in production. */
  readonly compliance: Readonly<{ sanctionsScreening: Readonly<{ adapter: "manual" | "stub" }> }>;
  readonly authEmail: Readonly<{
    provider: "disabled" | "resend";
    from: string | null;
    apiKey: string | null;
    traderAppOrigin: string;
    adminAppOrigin: string;
    requestTimeoutMilliseconds: number;
    encryptionKeyBase64: string;
  }>;
  readonly history: Readonly<{
    baseUrl: string;
    requestTimeoutMilliseconds: number;
    rateLimit: Readonly<{ windowSeconds: number; maxAttempts: number }>;
  }>;
  readonly auth: Readonly<{
    issuer: string;
    trader: Readonly<{
      secret: string;
      audience: string;
      accessTtlSeconds: number;
      sessionTtlSeconds: number;
    }>;
    admin: Readonly<{
      secret: string;
      audience: string;
      accessTtlSeconds: number;
      sessionTtlSeconds: number;
      idleTtlSeconds: number;
      preauthTtlSeconds: number;
      localPasswordOnlyAdminId: string | undefined;
      reauthTtlSeconds: number;
      maxActiveSessions: number;
      totpPeriodSeconds: number;
      totpDriftSteps: number;
      /** S-15: current key encrypts new seeds as `v1:<id>:…`; previous keys only decrypt. */
      totpKeyring: DataKeyring;
    }>;
    support: Readonly<{
      secret: string;
      audience: string;
      accessTtlSeconds: number;
      sessionTtlSeconds: number;
    }>;
    emailVerificationTtlSeconds: number;
    passwordResetTtlSeconds: number;
    argon2: Readonly<{ memoryKiB: number; timeCost: number; parallelism: number }>;
    rateLimit: Readonly<{ windowSeconds: number; maxAttempts: number; ipMaxAttempts: number }>;
  }>;
  /** P-02 (D-45): chain data sources and timing for the payout reconciliation. */
  readonly payoutReconciliation: Readonly<{
    batchSize: number;
    graceSeconds: number;
    baseBackoffSeconds: number;
    maxBackoffSeconds: number;
    requestTimeoutMilliseconds: number;
    chains: Readonly<
      Record<
        "BTC" | "TRON" | "ETHEREUM" | "BSC",
        Readonly<{
          baseUrl: string;
          apiKey: string | null;
          confirmations: number;
          firmWallet: string | null;
        }>
      >
    >;
  }>;
  readonly payment: Readonly<{
    provider: "mock" | "nowpayments";
    /** Local/test harness override; null means the mock draws a random secret per process. */
    mockCallbackSecret: string | null;
    sourceCurrency: "USD";
    requestTimeoutMilliseconds: number;
    webhookMaximumBodyBytes: number;
    nowpayments: Readonly<{
      baseUrl: string;
      apiKey: string | null;
      ipnSecret: string | null;
      /** Null means every known profile is tried (NP-R1). */
      ipnSignatureProfile: NowPaymentsIpnSignatureProfile | null;
      authEmail: string | null;
      authPassword: string | null;
      ipnCallbackUrl: string | null;
      successUrl: string | null;
      cancelUrl: string | null;
      partiallyPaidUrl: string | null;
      createEnabled: boolean;
      payCurrencies: readonly NowPaymentsPayCurrency[];
      checkoutTtlMinutes: number;
      requestTimeoutMilliseconds: number;
      maxResponseBytes: number;
      fixedRate: boolean;
      feePaidByUser: boolean;
      lateWatchHours: number;
    }>;
    reconciliation: Readonly<{
      batchSize: number;
      staleAfterSeconds: number;
      claimTtlSeconds: number;
      maximumConsecutiveFailures: number;
      pendingPollSeconds: number;
      baseBackoffSeconds: number;
    }>;
  }>;
}

export interface EngineConfig extends RuntimeConfig, InfrastructureConfig {
  readonly serviceName: "engine";
  readonly port: number;
  /** O-01: internal-only Prometheus listener (never published, never proxied by the edge). */
  readonly metricsPort: number;
  readonly instanceId: string;
  readonly ownershipMode: "SINGLE";
  readonly utcRiskRecoveryConcurrency: number;
  readonly brokerTimeZone: string;
  readonly internal: Readonly<{
    apiBaseUrl: string;
    authSecret: string;
    requestTimeoutMilliseconds: number;
  }>;
  readonly auth: Readonly<{
    issuer: string;
    trader: Readonly<{ secret: string; audience: string }>;
  }>;
  readonly realtime: Readonly<{
    path: "/realtime";
    allowedOrigins: readonly string[];
    authTimeoutMilliseconds: number;
    heartbeatIntervalMilliseconds: number;
    maximumInboundBytes: number;
    maximumBufferedBytes: number;
    maximumCriticalQueueBytes: number;
    maximumCriticalFrames: number;
    maximumLossyFrames: number;
  }>;
  readonly execution: Readonly<{
    spreadMarkupPoints: string;
    adverseSlippagePoints: string;
    commission: string;
  }>;
  readonly marketData: Readonly<{
    provider: "mock" | "biquote";
    /** Test-only internal tick ingest; config refuses it outside local/test or without mock. */
    harnessIngest: boolean;
    symbols: readonly string[];
    staleAfterMillisecondsByAssetClass: Readonly<{
      FOREX: number;
      METAL: number;
      INDEX: number;
    }>;
    futureToleranceMilliseconds: number;
    initialRetryMilliseconds: number;
    maximumRetryMilliseconds: number;
    maximumSpreadBasisPoints: string;
    maximumJumpBasisPoints: string;
    biquote: Readonly<{ hubUrl: string; baseUrl: string }>;
  }>;
}

export interface WorkerConfig extends RuntimeConfig, InfrastructureConfig {
  readonly serviceName: "worker";
  /** R-05: internal-only listener for `/health` and `/metrics`. */
  readonly health: Readonly<{ port: number; heartbeatMaxAgeSeconds: number }>;
  /** R-03: bound on waiting for in-flight jobs when the Worker stops. */
  readonly shutdownTimeoutMilliseconds: number;
  readonly authEmail: ApiConfig["authEmail"];
  readonly internal: Readonly<{
    apiBaseUrl: string;
    authSecret: string;
    requestTimeoutMilliseconds: number;
  }>;
  readonly paymentReconciliation: Readonly<{
    intervalMilliseconds: number;
    /** Deadline for the internal reconcile call (XR1-M3), not the generic internal timeout. */
    requestTimeoutMilliseconds: number;
  }>;
  readonly payoutReconciliation: Readonly<{ intervalMilliseconds: number }>;
  readonly privacyJobs: Readonly<{ intervalMilliseconds: number }>;
}

function infrastructureConfig(
  parsed: z.output<typeof infrastructureEnvironmentSchema>,
  poolMax: number,
) {
  return {
    appEnv: parsed.APP_ENV,
    nodeEnv: parsed.NODE_ENV,
    appVersion: parsed.APP_VERSION,
    logLevel: parsed.LOG_LEVEL,
    database: Object.freeze({ url: parsed.DATABASE_URL, poolMax }),
    redis: Object.freeze({ url: parsed.REDIS_URL }),
    observability: Object.freeze({
      sentryDsn: parsed.SENTRY_DSN ?? null,
      release: parsed.SENTRY_RELEASE ?? parsed.APP_VERSION,
      environment: parsed.APP_ENV,
      crashFlushTimeoutMilliseconds: parsed.CRASH_FLUSH_TIMEOUT_MS,
    }),
  } as const;
}

export function loadApiConfig(environment?: RawEnvironment): ApiConfig {
  const result = apiEnvironmentSchema.safeParse(readRawEnvironment(environment));

  if (!result.success) {
    throw new ConfigurationError("api", result.error.issues);
  }

  const parsed = result.data;
  const payCurrencyResult = parseNowPaymentsPayCurrencies(parsed.NOWPAYMENTS_PAY_CURRENCIES);
  const payCurrencies: readonly NowPaymentsPayCurrency[] = payCurrencyResult.ok
    ? payCurrencyResult.value
    : [];
  return Object.freeze({
    ...infrastructureConfig(parsed, parsed.API_DATABASE_POOL_MAX),
    serviceName: "api",
    port: parsed.PORT ?? parsed.API_PORT,
    metricsPort: parsed.API_METRICS_PORT,
    trustedProxyHops: parsed.TRUSTED_PROXY_HOPS ?? 0,
    brokerTimeZone: parsed.BROKER_TIME_ZONE ?? "UTC",
    corsAllowedOrigins: Object.freeze(
      parsed.CORS_ALLOWED_ORIGINS.split(",")
        .map((origin) => origin.trim())
        .filter((origin) => origin.length > 0),
    ),
    cookies: Object.freeze({
      secure:
        parsed.COOKIE_SECURE === undefined
          ? parsed.APP_ENV !== "local"
          : parsed.COOKIE_SECURE === "true",
      csrfCookieName: parsed.CSRF_COOKIE_NAME,
    }),
    internal: Object.freeze({
      engineBaseUrl: parsed.ENGINE_INTERNAL_URL.replace(/\/$/, ""),
      authSecret: parsed.INTERNAL_SERVICE_AUTH_SECRET,
      requestTimeoutMilliseconds: parsed.INTERNAL_REQUEST_TIMEOUT_MS,
    }),
    realtime: Object.freeze({ ticketTtlSeconds: parsed.REALTIME_TICKET_TTL_SECONDS }),
    compliance: Object.freeze({
      sanctionsScreening: Object.freeze({
        adapter:
          parsed.SANCTIONS_SCREENING_ADAPTER ??
          (parsed.APP_ENV === "local" || parsed.APP_ENV === "test" ? "stub" : "manual"),
      }),
    }),
    dataProtection: Object.freeze({
      kyc: Object.freeze({
        keyring: dataKeyring(
          {
            id: parsed.KYC_DATA_ENCRYPTION_KEY_ID,
            keyBase64: parsed.KYC_DATA_ENCRYPTION_KEY_BASE64,
          },
          parsed.KYC_DATA_PREVIOUS_KEYS,
        ),
        // Local/test keep a throwaway fallback for unset or relative roots.
        storageRoot:
          parsed.KYC_PRIVATE_STORAGE_ROOT !== undefined &&
          path.isAbsolute(parsed.KYC_PRIVATE_STORAGE_ROOT)
            ? parsed.KYC_PRIVATE_STORAGE_ROOT
            : "/tmp/prop-venturas-private-kyc",
      }),
      payoutDestination: Object.freeze({
        keyring: dataKeyring(
          {
            id: parsed.PAYOUT_DESTINATION_ENCRYPTION_KEY_ID,
            keyBase64: parsed.PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64,
          },
          parsed.PAYOUT_DESTINATION_PREVIOUS_KEYS,
        ),
      }),
      dsarExport: Object.freeze({
        keyring: dataKeyring(
          {
            id: parsed.DSAR_EXPORT_ENCRYPTION_KEY_ID,
            keyBase64: parsed.DSAR_EXPORT_ENCRYPTION_KEY_BASE64,
          },
          parsed.DSAR_EXPORT_PREVIOUS_KEYS,
        ),
        // Local/test keep a throwaway fallback for unset or relative roots.
        storageRoot:
          parsed.DSAR_EXPORT_STORAGE_ROOT !== undefined &&
          path.isAbsolute(parsed.DSAR_EXPORT_STORAGE_ROOT)
            ? parsed.DSAR_EXPORT_STORAGE_ROOT
            : "/tmp/prop-venturas-dsar-exports",
      }),
      identityLinkage: Object.freeze({ hmacKeyBase64: parsed.IDENTITY_LINKAGE_HMAC_KEY_BASE64 }),
    }),
    authEmail: Object.freeze({
      provider: parsed.AUTH_EMAIL_PROVIDER,
      from: parsed.AUTH_EMAIL_FROM ?? null,
      apiKey: parsed.RESEND_API_KEY ?? null,
      traderAppOrigin: parsed.TRADER_APP_ORIGIN ?? "http://localhost:3000",
      adminAppOrigin: parsed.ADMIN_APP_ORIGIN ?? "http://localhost:3001",
      requestTimeoutMilliseconds: parsed.AUTH_EMAIL_TIMEOUT_MS,
      encryptionKeyBase64: parsed.AUTH_EMAIL_ENCRYPTION_KEY_BASE64 ?? localAuthEmailEncryptionKey,
    }),
    history: Object.freeze({
      baseUrl: (parsed.BIQUOTE_BASE_URL ?? "https://biquote.io").replace(/\/$/, ""),
      requestTimeoutMilliseconds: parsed.BIQUOTE_HISTORY_REQUEST_TIMEOUT_MS,
      rateLimit: Object.freeze({
        windowSeconds: parsed.TRADING_HISTORY_RATE_LIMIT_WINDOW_SECONDS,
        maxAttempts: parsed.TRADING_HISTORY_RATE_LIMIT_MAX_ATTEMPTS,
      }),
    }),
    auth: Object.freeze({
      issuer: parsed.AUTH_JWT_ISSUER,
      trader: Object.freeze({
        secret: parsed.TRADER_JWT_SECRET,
        audience: parsed.TRADER_JWT_AUDIENCE,
        accessTtlSeconds: parsed.TRADER_ACCESS_TTL_SECONDS,
        sessionTtlSeconds: parsed.TRADER_SESSION_TTL_SECONDS,
      }),
      admin: Object.freeze({
        secret: parsed.ADMIN_JWT_SECRET,
        audience: parsed.ADMIN_JWT_AUDIENCE,
        accessTtlSeconds: parsed.ADMIN_ACCESS_TTL_SECONDS,
        sessionTtlSeconds: parsed.ADMIN_SESSION_TTL_SECONDS,
        idleTtlSeconds: parsed.ADMIN_IDLE_TTL_SECONDS,
        preauthTtlSeconds: parsed.ADMIN_PREAUTH_TTL_SECONDS,
        localPasswordOnlyAdminId: parsed.LOCAL_ADMIN_PASSWORD_ONLY_ID,
        reauthTtlSeconds: parsed.ADMIN_REAUTH_TTL_SECONDS,
        maxActiveSessions: parsed.ADMIN_MAX_ACTIVE_SESSIONS,
        totpPeriodSeconds: parsed.ADMIN_TOTP_PERIOD_SECONDS,
        totpDriftSteps: parsed.ADMIN_TOTP_DRIFT_STEPS,
        totpKeyring: dataKeyring(
          { id: parsed.ADMIN_TOTP_ENCRYPTION_KEY_ID, keyBase64: parsed.ADMIN_TOTP_ENCRYPTION_KEY },
          parsed.ADMIN_TOTP_PREVIOUS_KEYS,
        ),
      }),
      support: Object.freeze({
        secret: parsed.SUPPORT_JWT_SECRET,
        audience: parsed.SUPPORT_JWT_AUDIENCE,
        accessTtlSeconds: parsed.SUPPORT_ACCESS_TTL_SECONDS,
        sessionTtlSeconds: parsed.SUPPORT_SESSION_TTL_SECONDS,
      }),
      emailVerificationTtlSeconds: parsed.EMAIL_VERIFICATION_TTL_SECONDS,
      passwordResetTtlSeconds: parsed.PASSWORD_RESET_TTL_SECONDS,
      argon2: Object.freeze({
        memoryKiB: parsed.ARGON2_MEMORY_KIB,
        timeCost: parsed.ARGON2_TIME_COST,
        parallelism: parsed.ARGON2_PARALLELISM,
      }),
      rateLimit: Object.freeze({
        windowSeconds: parsed.AUTH_RATE_LIMIT_WINDOW_SECONDS,
        maxAttempts: parsed.AUTH_RATE_LIMIT_MAX_ATTEMPTS,
        ipMaxAttempts: parsed.AUTH_RATE_LIMIT_IP_MAX_ATTEMPTS,
      }),
    }),
    payoutReconciliation: Object.freeze({
      batchSize: parsed.PAYOUT_RECONCILIATION_BATCH_SIZE,
      graceSeconds: parsed.PAYOUT_RECONCILIATION_GRACE_SECONDS,
      baseBackoffSeconds: parsed.PAYOUT_RECONCILIATION_BASE_BACKOFF_SECONDS,
      maxBackoffSeconds: parsed.PAYOUT_RECONCILIATION_MAX_BACKOFF_SECONDS,
      requestTimeoutMilliseconds: parsed.PAYOUT_CHAIN_REQUEST_TIMEOUT_MS,
      chains: Object.freeze({
        BTC: Object.freeze({
          baseUrl: parsed.PAYOUT_BTC_API_URL.replace(/\/$/, ""),
          apiKey: parsed.PAYOUT_BTC_API_KEY ?? null,
          confirmations: parsed.PAYOUT_BTC_CONFIRMATIONS,
          firmWallet: parsed.PAYOUT_FIRM_WALLET_BTC ?? null,
        }),
        TRON: Object.freeze({
          baseUrl: parsed.PAYOUT_TRON_API_URL.replace(/\/$/, ""),
          apiKey: parsed.PAYOUT_TRON_API_KEY ?? null,
          confirmations: parsed.PAYOUT_TRON_CONFIRMATIONS,
          firmWallet: parsed.PAYOUT_FIRM_WALLET_TRON ?? null,
        }),
        ETHEREUM: Object.freeze({
          baseUrl: parsed.PAYOUT_ETHEREUM_RPC_URL.replace(/\/$/, ""),
          apiKey: parsed.PAYOUT_ETHEREUM_RPC_API_KEY ?? null,
          confirmations: parsed.PAYOUT_ETHEREUM_CONFIRMATIONS,
          firmWallet: parsed.PAYOUT_FIRM_WALLET_ETHEREUM ?? null,
        }),
        BSC: Object.freeze({
          baseUrl: parsed.PAYOUT_BSC_RPC_URL.replace(/\/$/, ""),
          apiKey: parsed.PAYOUT_BSC_RPC_API_KEY ?? null,
          confirmations: parsed.PAYOUT_BSC_CONFIRMATIONS,
          firmWallet: parsed.PAYOUT_FIRM_WALLET_BSC ?? null,
        }),
      }),
    }),
    payment: Object.freeze({
      provider: parsed.PAYMENT_PROVIDER ?? "mock",
      mockCallbackSecret: parsed.MOCK_PAYMENT_CALLBACK_SECRET ?? null,
      sourceCurrency: "USD",
      requestTimeoutMilliseconds: parsed.NOWPAYMENTS_REQUEST_TIMEOUT_MS,
      webhookMaximumBodyBytes: 65_536,
      nowpayments: Object.freeze({
        baseUrl: parsed.NOWPAYMENTS_API_BASE_URL.replace(/\/+$/, ""),
        apiKey: parsed.NOWPAYMENTS_API_KEY ?? null,
        ipnSecret: parsed.NOWPAYMENTS_IPN_SECRET ?? null,
        ipnSignatureProfile: parsed.NOWPAYMENTS_IPN_SIGNATURE_PROFILE ?? null,
        authEmail: parsed.NOWPAYMENTS_AUTH_EMAIL ?? null,
        authPassword: parsed.NOWPAYMENTS_AUTH_PASSWORD ?? null,
        ipnCallbackUrl: parsed.NOWPAYMENTS_IPN_CALLBACK_URL ?? null,
        successUrl: parsed.NOWPAYMENTS_SUCCESS_URL ?? null,
        cancelUrl: parsed.NOWPAYMENTS_CANCEL_URL ?? null,
        partiallyPaidUrl: parsed.NOWPAYMENTS_PARTIALLY_PAID_URL ?? null,
        createEnabled: parsed.NOWPAYMENTS_CREATE_ENABLED === "true",
        payCurrencies: Object.freeze(payCurrencies),
        checkoutTtlMinutes: parsed.NOWPAYMENTS_CHECKOUT_TTL_MINUTES,
        requestTimeoutMilliseconds: parsed.NOWPAYMENTS_REQUEST_TIMEOUT_MS,
        maxResponseBytes: parsed.NOWPAYMENTS_MAX_RESPONSE_BYTES,
        fixedRate: parsed.NOWPAYMENTS_FIXED_RATE === "true",
        feePaidByUser: parsed.NOWPAYMENTS_FEE_PAID_BY_USER === "true",
        lateWatchHours: parsed.NOWPAYMENTS_LATE_WATCH_HOURS,
      }),
      reconciliation: Object.freeze({
        batchSize: parsed.PAYMENT_RECONCILIATION_BATCH_SIZE,
        staleAfterSeconds: parsed.PAYMENT_RECONCILIATION_STALE_SECONDS,
        claimTtlSeconds: parsed.PAYMENT_RECONCILIATION_CLAIM_TTL_SECONDS,
        maximumConsecutiveFailures: parsed.PAYMENT_RECONCILIATION_MAX_CONSECUTIVE_FAILURES,
        pendingPollSeconds: parsed.PAYMENT_RECONCILIATION_PENDING_POLL_SECONDS,
        baseBackoffSeconds: parsed.PAYMENT_RECONCILIATION_BASE_BACKOFF_SECONDS,
      }),
    }),
  });
}

/** L-06: every variable each service reads; `.env.example` must list each one (drift test). */
export const SERVICE_ENVIRONMENT_KEYS: Readonly<
  Record<"api" | "engine" | "worker", readonly string[]>
> = Object.freeze({
  api: Object.freeze(Object.keys(apiEnvironmentSchema.shape)),
  engine: Object.freeze(Object.keys(engineEnvironmentSchema.shape)),
  worker: Object.freeze(Object.keys(workerEnvironmentSchema.shape)),
});

export function loadEngineConfig(environment?: RawEnvironment): EngineConfig {
  const result = engineEnvironmentSchema.safeParse(readRawEnvironment(environment));

  if (!result.success) {
    throw new ConfigurationError("engine", result.error.issues);
  }

  const parsed = result.data;
  return Object.freeze({
    ...infrastructureConfig(parsed, parsed.ENGINE_DATABASE_POOL_MAX),
    serviceName: "engine",
    port: parsed.PORT ?? parsed.ENGINE_PORT,
    metricsPort: parsed.ENGINE_METRICS_PORT,
    instanceId: parsed.ENGINE_INSTANCE_ID,
    ownershipMode: parsed.ENGINE_OWNERSHIP_MODE,
    utcRiskRecoveryConcurrency: parsed.UTC_RISK_RECOVERY_CONCURRENCY,
    brokerTimeZone: parsed.BROKER_TIME_ZONE ?? "UTC",
    internal: Object.freeze({
      apiBaseUrl: parsed.API_INTERNAL_URL.replace(/\/$/, ""),
      authSecret: parsed.INTERNAL_SERVICE_AUTH_SECRET,
      requestTimeoutMilliseconds: parsed.INTERNAL_REQUEST_TIMEOUT_MS,
    }),
    auth: Object.freeze({
      issuer: parsed.AUTH_JWT_ISSUER,
      trader: Object.freeze({
        secret: parsed.TRADER_JWT_SECRET,
        audience: parsed.TRADER_JWT_AUDIENCE,
      }),
    }),
    realtime: Object.freeze({
      path: "/realtime",
      allowedOrigins: Object.freeze(
        parsed.CORS_ALLOWED_ORIGINS.split(",")
          .map((origin) => origin.trim())
          .filter((origin) => origin.length > 0),
      ),
      authTimeoutMilliseconds: parsed.REALTIME_AUTH_TIMEOUT_MS,
      heartbeatIntervalMilliseconds: parsed.REALTIME_HEARTBEAT_INTERVAL_MS,
      maximumInboundBytes: parsed.REALTIME_MAX_INBOUND_BYTES,
      maximumBufferedBytes: parsed.REALTIME_MAX_BUFFERED_BYTES,
      maximumCriticalQueueBytes: parsed.REALTIME_MAX_CRITICAL_QUEUE_BYTES,
      maximumCriticalFrames: parsed.REALTIME_MAX_CRITICAL_FRAMES,
      maximumLossyFrames: parsed.REALTIME_MAX_LOSSY_FRAMES,
    }),
    execution: Object.freeze({
      spreadMarkupPoints: parsed.EXECUTION_SPREAD_MARKUP_POINTS,
      adverseSlippagePoints: parsed.EXECUTION_ADVERSE_SLIPPAGE_POINTS,
      commission: parsed.EXECUTION_COMMISSION,
    }),
    marketData: Object.freeze({
      provider: parsed.MARKET_DATA_PROVIDER ?? "mock",
      harnessIngest: parsed.MARKET_DATA_HARNESS_INGEST === "true",
      symbols: Object.freeze(parsed.MARKET_DATA_SYMBOLS.split(",").map((symbol) => symbol.trim())),
      staleAfterMillisecondsByAssetClass: Object.freeze({
        FOREX: parsed.MARKET_DATA_STALE_FOREX_MS,
        METAL: parsed.MARKET_DATA_STALE_METAL_MS,
        INDEX: parsed.MARKET_DATA_STALE_INDEX_MS,
      }),
      futureToleranceMilliseconds: parsed.MARKET_DATA_FUTURE_TOLERANCE_MS,
      initialRetryMilliseconds: parsed.MARKET_DATA_INITIAL_RETRY_MS,
      maximumRetryMilliseconds: parsed.MARKET_DATA_MAX_RETRY_MS,
      maximumSpreadBasisPoints: parsed.MARKET_DATA_MAX_SPREAD_BPS,
      maximumJumpBasisPoints: parsed.MARKET_DATA_MAX_JUMP_BPS,
      biquote: Object.freeze({
        hubUrl: parsed.BIQUOTE_HUB_URL,
        baseUrl: parsed.BIQUOTE_BASE_URL,
      }),
    }),
  });
}

export function loadWorkerConfig(environment?: RawEnvironment): WorkerConfig {
  const result = workerEnvironmentSchema.safeParse(readRawEnvironment(environment));

  if (!result.success) {
    throw new ConfigurationError("worker", result.error.issues);
  }

  const parsed = result.data;
  return Object.freeze({
    ...infrastructureConfig(parsed, parsed.WORKER_DATABASE_POOL_MAX),
    serviceName: "worker",
    health: Object.freeze({
      port: parsed.WORKER_HEALTH_PORT,
      heartbeatMaxAgeSeconds: parsed.WORKER_HEARTBEAT_MAX_AGE_SECONDS,
    }),
    shutdownTimeoutMilliseconds: parsed.WORKER_SHUTDOWN_TIMEOUT_MS,
    authEmail: Object.freeze({
      provider: parsed.AUTH_EMAIL_PROVIDER,
      from: parsed.AUTH_EMAIL_FROM ?? null,
      apiKey: parsed.RESEND_API_KEY ?? null,
      traderAppOrigin: parsed.TRADER_APP_ORIGIN ?? "http://localhost:3000",
      adminAppOrigin: parsed.ADMIN_APP_ORIGIN ?? "http://localhost:3001",
      requestTimeoutMilliseconds: parsed.AUTH_EMAIL_TIMEOUT_MS,
      encryptionKeyBase64: parsed.AUTH_EMAIL_ENCRYPTION_KEY_BASE64 ?? localAuthEmailEncryptionKey,
    }),
    internal: Object.freeze({
      apiBaseUrl: parsed.API_INTERNAL_URL.replace(/\/$/, ""),
      authSecret: parsed.INTERNAL_SERVICE_AUTH_SECRET,
      requestTimeoutMilliseconds: parsed.INTERNAL_REQUEST_TIMEOUT_MS,
    }),
    paymentReconciliation: Object.freeze({
      intervalMilliseconds: parsed.PAYMENT_RECONCILIATION_INTERVAL_MS,
      requestTimeoutMilliseconds: parsed.PAYMENT_RECONCILE_REQUEST_TIMEOUT_MS,
    }),
    payoutReconciliation: Object.freeze({
      intervalMilliseconds: parsed.PAYOUT_RECONCILIATION_INTERVAL_MS,
    }),
    privacyJobs: Object.freeze({ intervalMilliseconds: parsed.PRIVACY_JOB_INTERVAL_MS }),
  });
}
