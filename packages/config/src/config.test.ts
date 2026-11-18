import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { loadDatabaseToolingConfig } from "./database-tooling.js";
import { ConfigurationError, LOCAL_PORTS } from "./environment.js";
import { loadPublicRealtimeConfig, loadWebConfig } from "./public.js";
import {
  SERVICE_ENVIRONMENT_KEYS,
  loadApiConfig,
  loadEngineConfig,
  loadWorkerConfig,
} from "./server.js";
import type { RawEnvironment } from "./raw-environment.js";

const BASE_ENVIRONMENT = {
  APP_ENV: "local",
  NODE_ENV: "development",
  DATABASE_URL: "postgresql://propfirm_v2:local@localhost:5433/propfirm_v2",
  REDIS_URL: "redis://localhost:6380",
} satisfies RawEnvironment;

const encoded = (value: string): string => Buffer.from(value, "utf8").toString("base64");
/** Deterministic 32-byte fixture key with full-byte entropy (never a real secret). */
const fixtureKey = (label: string): string =>
  createHash("sha256").update(`prop-venturas-config-fixture:${label}`).digest("base64");
/** P-06: valid-format, unspendable placeholder addresses (zero/burn), never a real firm wallet. */
const FIRM_WALLET_FIXTURES = {
  PAYOUT_FIRM_WALLET_BTC: "1111111111111111111114oLvT2",
  PAYOUT_FIRM_WALLET_TRON: "T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb",
  PAYOUT_FIRM_WALLET_ETHEREUM: "0x000000000000000000000000000000000000dEaD",
  PAYOUT_FIRM_WALLET_BSC: "0x000000000000000000000000000000000000dEaD",
} as const;
const PRODUCTION_ENVIRONMENT = {
  ...BASE_ENVIRONMENT,
  ...FIRM_WALLET_FIXTURES,
  APP_ENV: "production",
  NODE_ENV: "production",
  COOKIE_SECURE: "true",
  BROKER_TIME_ZONE: "America/New_York",
  TRADER_JWT_SECRET: fixtureKey("TRADER_JWT_SECRET"),
  ADMIN_JWT_SECRET: fixtureKey("ADMIN_JWT_SECRET"),
  SUPPORT_JWT_SECRET: fixtureKey("SUPPORT_JWT_SECRET"),
  INTERNAL_SERVICE_AUTH_SECRET: fixtureKey("INTERNAL_SERVICE_AUTH_SECRET"),
  ENGINE_INTERNAL_URL: "https://engine.internal.example",
  API_INTERNAL_URL: "https://api.internal.example/api/v1",
  ADMIN_TOTP_ENCRYPTION_KEY: fixtureKey("ADMIN_TOTP_ENCRYPTION_KEY"),
  KYC_DATA_ENCRYPTION_KEY_BASE64: fixtureKey("KYC_DATA_ENCRYPTION_KEY_BASE64"),
  PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64: fixtureKey("PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64"),
  IDENTITY_LINKAGE_HMAC_KEY_BASE64: fixtureKey("IDENTITY_LINKAGE_HMAC_KEY_BASE64"),
  DSAR_EXPORT_ENCRYPTION_KEY_BASE64: fixtureKey("DSAR_EXPORT_ENCRYPTION_KEY_BASE64"),
  DSAR_EXPORT_STORAGE_ROOT: "/srv/prop-venturas/private/exports",
  KYC_PRIVATE_STORAGE_ROOT: "/srv/prop-venturas/private/kyc",
  MARKET_DATA_PROVIDER: "biquote",
  BIQUOTE_BASE_URL: "https://biquote.example.test",
  PAYMENT_PROVIDER: "nowpayments",
  NOWPAYMENTS_API_KEY: "synthetic-np-api-key-0001",
  NOWPAYMENTS_IPN_SECRET: "synthetic-np-ipn-secret-0001",
  NOWPAYMENTS_IPN_CALLBACK_URL: "https://api.example.test/api/v1/webhooks/payments/nowpayments",
  NOWPAYMENTS_SUCCESS_URL: "https://trader.example.test/checkout/success",
  NOWPAYMENTS_CANCEL_URL: "https://trader.example.test/checkout/cancel",
  AUTH_EMAIL_PROVIDER: "resend",
  AUTH_EMAIL_FROM: "security@example.test",
  RESEND_API_KEY: "re_fixture_only",
  AUTH_EMAIL_ENCRYPTION_KEY_BASE64: encoded("production-auth-email-key-v2!!!!"),
  TRADER_APP_ORIGIN: "https://trader.example.test",
  ADMIN_APP_ORIGIN: "https://admin.example.test",
  SUPPORT_APP_ORIGIN: "https://support.example.test",
  CORS_ALLOWED_ORIGINS:
    "https://trader.example.test,https://admin.example.test,https://support.example.test",
  TRUSTED_PROXY_HOPS: "1",
} satisfies RawEnvironment;

const DATABASE_TOOLING_ENVIRONMENT = {
  APP_ENV: "local",
  DATABASE_URL: BASE_ENVIRONMENT.DATABASE_URL,
  MIGRATION_MODE: "apply",
  MIGRATION_DEPLOYMENT_CONTEXT: "local",
} satisfies RawEnvironment;

describe("Phase 3 bounded database pool and UTC configuration", () => {
  it("retains service defaults and accepts explicit bounded overrides", () => {
    expect(loadApiConfig(BASE_ENVIRONMENT).database.poolMax).toBe(10);
    expect(loadEngineConfig(BASE_ENVIRONMENT).database.poolMax).toBe(8);
    expect(loadWorkerConfig(BASE_ENVIRONMENT).database.poolMax).toBe(2);
    for (const size of ["1", "2"])
      expect(() =>
        loadEngineConfig({ ...BASE_ENVIRONMENT, ENGINE_DATABASE_POOL_MAX: size }),
      ).toThrow();
    expect(
      loadEngineConfig({
        ...BASE_ENVIRONMENT,
        ENGINE_DATABASE_POOL_MAX: "12",
        UTC_RISK_RECOVERY_CONCURRENCY: "6",
      }),
    ).toMatchObject({ database: { poolMax: 12 }, utcRiskRecoveryConcurrency: 6 });
  });
  it.each(["0", "-1", "65", "NaN", "2.5"])("rejects unsafe pool size %s", (value) => {
    expect(() =>
      loadEngineConfig({ ...BASE_ENVIRONMENT, ENGINE_DATABASE_POOL_MAX: value }),
    ).toThrow();
    expect(() =>
      loadWorkerConfig({ ...BASE_ENVIRONMENT, WORKER_DATABASE_POOL_MAX: value }),
    ).toThrow();
    expect(() => loadApiConfig({ ...BASE_ENVIRONMENT, API_DATABASE_POOL_MAX: value })).toThrow();
  });
  it.each(["0", "33", "2.5"])("rejects unsafe UTC lane count %s", (value) => {
    expect(() =>
      loadEngineConfig({ ...BASE_ENVIRONMENT, UTC_RISK_RECOVERY_CONCURRENCY: value }),
    ).toThrow();
  });
});

describe("typed runtime configuration", () => {
  it("defaults to mandatory Admin 2FA and scopes password-only login to one local identity", () => {
    expect(loadApiConfig(BASE_ENVIRONMENT).auth.admin.localPasswordOnlyAdminId).toBeUndefined();
    const id = "555d0681-1b65-4826-b1bc-659f6b67b08b";
    expect(
      loadApiConfig({ ...BASE_ENVIRONMENT, LOCAL_ADMIN_PASSWORD_ONLY_ID: id }).auth.admin
        .localPasswordOnlyAdminId,
    ).toBe(id);
    for (const overrides of [
      { APP_ENV: "test" },
      { APP_ENV: "staging" },
      { APP_ENV: "production" },
      { NODE_ENV: "production" },
      { DATABASE_URL: "postgresql://fixture:fixture@db.example.test/demo" },
    ]) {
      expect(() =>
        loadApiConfig({ ...BASE_ENVIRONMENT, ...overrides, LOCAL_ADMIN_PASSWORD_ONLY_ID: id }),
      ).toThrow("LOCAL_ADMIN_PASSWORD_ONLY_ID");
    }
  });

  it("requires matching auth-email delivery configuration in production workers", () => {
    expect(loadWorkerConfig(PRODUCTION_ENVIRONMENT).authEmail.provider).toBe("resend");
    expect(() =>
      loadWorkerConfig({ ...PRODUCTION_ENVIRONMENT, AUTH_EMAIL_ENCRYPTION_KEY_BASE64: undefined }),
    ).toThrow("Invalid worker configuration: AUTH_EMAIL_ENCRYPTION_KEY_BASE64");
    expect(() =>
      loadWorkerConfig({ ...PRODUCTION_ENVIRONMENT, RESEND_API_KEY: undefined }),
    ).toThrow("Invalid worker configuration: AUTH_EMAIL_PROVIDER");
  });
  it("requires a real auth delivery provider and secure app origins outside local/test", () => {
    for (const field of [
      "AUTH_EMAIL_PROVIDER",
      "AUTH_EMAIL_FROM",
      "RESEND_API_KEY",
      "AUTH_EMAIL_ENCRYPTION_KEY_BASE64",
      "TRADER_APP_ORIGIN",
      "ADMIN_APP_ORIGIN",
      "SUPPORT_APP_ORIGIN",
    ]) {
      expect(() => loadApiConfig({ ...PRODUCTION_ENVIRONMENT, [field]: undefined })).toThrow(
        `Invalid api configuration: ${field}`,
      );
    }
    expect(() =>
      loadApiConfig({ ...PRODUCTION_ENVIRONMENT, TRADER_APP_ORIGIN: "http://trader.example.test" }),
    ).toThrow("Invalid api configuration: TRADER_APP_ORIGIN");
    expect(() =>
      loadApiConfig({
        ...PRODUCTION_ENVIRONMENT,
        AUTH_EMAIL_ENCRYPTION_KEY_BASE64: Buffer.alloc(32, 1).toString("base64"),
      }),
    ).toThrow("Invalid api configuration: AUTH_EMAIL_ENCRYPTION_KEY_BASE64");
    expect(() =>
      loadApiConfig({
        ...PRODUCTION_ENVIRONMENT,
        ADMIN_APP_ORIGIN: "https://admin.example.test/path",
      }),
    ).toThrow("Invalid api configuration: ADMIN_APP_ORIGIN");
    expect(loadApiConfig(PRODUCTION_ENVIRONMENT).authEmail).toMatchObject({
      provider: "resend",
      traderAppOrigin: "https://trader.example.test",
      adminAppOrigin: "https://admin.example.test",
    });
  });

  it("loads production NOWPayments configuration with documented defaults", () => {
    expect(loadApiConfig(PRODUCTION_ENVIRONMENT).payment).toEqual({
      provider: "nowpayments",
      mockCallbackSecret: null,
      sourceCurrency: "USD",
      requestTimeoutMilliseconds: 8_000,
      webhookMaximumBodyBytes: 65_536,
      nowpayments: {
        baseUrl: "https://api.nowpayments.io",
        apiKey: "synthetic-np-api-key-0001",
        ipnSecret: "synthetic-np-ipn-secret-0001",
        ipnSignatureProfile: null,
        authEmail: null,
        authPassword: null,
        ipnCallbackUrl: "https://api.example.test/api/v1/webhooks/payments/nowpayments",
        successUrl: "https://trader.example.test/checkout/success",
        cancelUrl: "https://trader.example.test/checkout/cancel",
        partiallyPaidUrl: null,
        createEnabled: false,
        payCurrencies: [],
        checkoutTtlMinutes: 60,
        requestTimeoutMilliseconds: 8_000,
        maxResponseBytes: 1_048_576,
        fixedRate: true,
        feePaidByUser: false,
        lateWatchHours: 168,
      },
      reconciliation: {
        batchSize: 25,
        staleAfterSeconds: 120,
        claimTtlSeconds: 300,
        maximumConsecutiveFailures: 12,
        pendingPollSeconds: 60,
        baseBackoffSeconds: 60,
      },
    });
  });

  it("lets an operator pin one IPN signature profile and rejects unknown profiles", () => {
    expect(
      loadApiConfig({
        ...PRODUCTION_ENVIRONMENT,
        NOWPAYMENTS_IPN_SIGNATURE_PROFILE: "SORTED_RECURSIVE_RAW_TOKENS",
      }).payment.nowpayments.ipnSignatureProfile,
    ).toBe("SORTED_RECURSIVE_RAW_TOKENS");
    expect(() =>
      loadApiConfig({ ...PRODUCTION_ENVIRONMENT, NOWPAYMENTS_IPN_SIGNATURE_PROFILE: "MD5" }),
    ).toThrow("Invalid api configuration: NOWPAYMENTS_IPN_SIGNATURE_PROFILE");
  });

  it.each([
    "NOWPAYMENTS_API_KEY",
    "NOWPAYMENTS_IPN_SECRET",
    "NOWPAYMENTS_IPN_CALLBACK_URL",
    "NOWPAYMENTS_SUCCESS_URL",
    "NOWPAYMENTS_CANCEL_URL",
  ])("requires %s whenever NOWPayments mode is selected", (field) => {
    expect(() => loadApiConfig({ ...PRODUCTION_ENVIRONMENT, [field]: undefined })).toThrow(
      `Invalid api configuration: ${field}`,
    );
  });

  it("allows deterministic mock payments in test and rejects mock in production", () => {
    expect(
      loadApiConfig({ ...BASE_ENVIRONMENT, APP_ENV: "test", NODE_ENV: "test" }).payment.provider,
    ).toBe("mock");
    expect(() => loadApiConfig({ ...PRODUCTION_ENVIRONMENT, PAYMENT_PROVIDER: "mock" })).toThrow(
      "Invalid api configuration: PAYMENT_PROVIDER",
    );
  });

  it("rejects the retired plisio provider with a message that names NOWPayments", () => {
    for (const environment of [PRODUCTION_ENVIRONMENT, BASE_ENVIRONMENT]) {
      let caught: unknown;
      try {
        loadApiConfig({ ...environment, PAYMENT_PROVIDER: "plisio" });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(ConfigurationError);
      const configurationError = caught as ConfigurationError;
      expect(configurationError.message).toBe("Invalid api configuration: PAYMENT_PROVIDER");
      expect(configurationError.issueMessages.join(" ")).toContain("NOWPayments");
      expect(configurationError.issueMessages.join(" ")).toContain("retired");
    }
  });

  it("accepts a documented accepted-coin allowlist and rejects malformed ones", () => {
    const parsed = loadApiConfig({
      ...BASE_ENVIRONMENT,
      NOWPAYMENTS_PAY_CURRENCIES: " btc:BTC:BITCOIN_MAINNET , usdttrc20:USDT:TRON_TRC20 ",
    }).payment.nowpayments.payCurrencies;
    expect(parsed).toEqual([
      { code: "btc", asset: "BTC", network: "BITCOIN_MAINNET" },
      { code: "usdttrc20", asset: "USDT", network: "TRON_TRC20" },
    ]);
    for (const value of [
      "btc",
      "btc:BTC",
      "BTC:BTC:BITCOIN_MAINNET",
      "btc:BTC:TRON_TRC20",
      "usdt:USDT:BITCOIN_MAINNET",
      "usdt:USDT:ETHEREUM",
      "eth:ETH:ETHEREUM",
      "btc:BTC:BITCOIN_MAINNET,btc:BTC:BITCOIN_MAINNET",
      "usdttrc20:USDT:TRON_TRC20,usdttrx:USDT:TRON_TRC20",
      "btc:BTC:BITCOIN_MAINNET,",
      "btc:BTC:BITCOIN_MAINNET:extra",
    ]) {
      expect(
        () => loadApiConfig({ ...BASE_ENVIRONMENT, NOWPAYMENTS_PAY_CURRENCIES: value }),
        value,
      ).toThrow("Invalid api configuration: NOWPAYMENTS_PAY_CURRENCIES");
    }
  });

  it("bounds the NOWPayments request timeout at ten seconds", () => {
    expect(
      loadApiConfig({ ...BASE_ENVIRONMENT, NOWPAYMENTS_REQUEST_TIMEOUT_MS: "2500" }).payment
        .requestTimeoutMilliseconds,
    ).toBe(2_500);
    expect(() =>
      loadApiConfig({ ...BASE_ENVIRONMENT, NOWPAYMENTS_REQUEST_TIMEOUT_MS: "10001" }),
    ).toThrow("Invalid api configuration: NOWPAYMENTS_REQUEST_TIMEOUT_MS");
  });

  it("XR1-M3: the Worker payment reconcile call has its own validated timeout", () => {
    // Default = 2 steps x 25 rows x 8000 ms provider timeout + 20000 ms margin.
    expect(2 * 25 * 8_000 + 20_000).toBe(420_000);
    const loaded = loadWorkerConfig(BASE_ENVIRONMENT);
    expect(loaded.paymentReconciliation.requestTimeoutMilliseconds).toBe(420_000);
    // Independent of the generic internal timeout.
    expect(loaded.internal.requestTimeoutMilliseconds).toBe(2_000);
    expect(
      loadWorkerConfig({ ...BASE_ENVIRONMENT, PAYMENT_RECONCILE_REQUEST_TIMEOUT_MS: "5000" })
        .paymentReconciliation.requestTimeoutMilliseconds,
    ).toBe(5_000);
    expect(
      loadWorkerConfig({ ...BASE_ENVIRONMENT, PAYMENT_RECONCILE_REQUEST_TIMEOUT_MS: "3600000" })
        .paymentReconciliation.requestTimeoutMilliseconds,
    ).toBe(3_600_000);
    // The worst case of the API bounds (2 x 100 rows x 10 s) fits under the cap.
    expect(2 * 100 * 10_000).toBeLessThanOrEqual(3_600_000);
    for (const value of ["4999", "3600001", "0", "-1", "2.5", "NaN", "abc"])
      expect(
        () =>
          loadWorkerConfig({ ...BASE_ENVIRONMENT, PAYMENT_RECONCILE_REQUEST_TIMEOUT_MS: value }),
        value,
      ).toThrow("Invalid worker configuration: PAYMENT_RECONCILE_REQUEST_TIMEOUT_MS");
  });

  it("replaces reconciliation attempts with consecutive failures and a pending poll cadence", () => {
    const loaded = loadApiConfig({
      ...BASE_ENVIRONMENT,
      PAYMENT_RECONCILIATION_MAX_CONSECUTIVE_FAILURES: "20",
      PAYMENT_RECONCILIATION_PENDING_POLL_SECONDS: "30",
    }).payment.reconciliation;
    expect(loaded).toMatchObject({ maximumConsecutiveFailures: 20, pendingPollSeconds: 30 });
    expect(Object.hasOwn(loaded, "maximumAttempts")).toBe(false);
    expect(SERVICE_ENVIRONMENT_KEYS.api).not.toContain("PAYMENT_RECONCILIATION_MAX_ATTEMPTS");
    expect(SERVICE_ENVIRONMENT_KEYS.api.some((key) => key.startsWith("PLISIO_"))).toBe(false);
  });

  it("loads explicit execution cost configuration without Number conversion of prices", () => {
    expect(
      loadEngineConfig({
        ...BASE_ENVIRONMENT,
        EXECUTION_SPREAD_MARKUP_POINTS: "0.02",
        EXECUTION_ADVERSE_SLIPPAGE_POINTS: "0.01",
        EXECUTION_COMMISSION: "1.25",
      }).execution,
    ).toEqual({
      spreadMarkupPoints: "0.02",
      adverseSlippagePoints: "0.01",
      commission: "1.25",
    });
    for (const field of [
      "EXECUTION_SPREAD_MARKUP_POINTS",
      "EXECUTION_ADVERSE_SLIPPAGE_POINTS",
      "EXECUTION_COMMISSION",
    ]) {
      expect(() => loadEngineConfig({ ...BASE_ENVIRONMENT, [field]: "-1" })).toThrow(
        ConfigurationError,
      );
    }
  });
  it("loads canonical local ports for server runtimes", () => {
    expect(loadApiConfig(BASE_ENVIRONMENT).port).toBe(LOCAL_PORTS.api);
    expect(loadEngineConfig(BASE_ENVIRONMENT)).toMatchObject({
      port: LOCAL_PORTS.engine,
      instanceId: "engine-local",
      ownershipMode: "SINGLE",
      brokerTimeZone: "UTC",
      marketData: {
        provider: "mock",
        staleAfterMillisecondsByAssetClass: {
          FOREX: 30_000,
          METAL: 30_000,
          INDEX: 30_000,
        },
        futureToleranceMilliseconds: 5_000,
      },
    });
    expect(loadWorkerConfig(BASE_ENVIRONMENT).serviceName).toBe("worker");
  });

  it("loads bounded Engine trader-realtime defaults and validates overrides", () => {
    expect(loadEngineConfig(BASE_ENVIRONMENT).realtime).toEqual({
      path: "/realtime",
      allowedOrigins: ["http://localhost:3000", "http://localhost:3001", "http://localhost:3002"],
      authTimeoutMilliseconds: 5_000,
      heartbeatIntervalMilliseconds: 30_000,
      maximumInboundBytes: 16_384,
      maximumBufferedBytes: 1_048_576,
      maximumCriticalQueueBytes: 262_144,
      maximumCriticalFrames: 64,
      maximumLossyFrames: 64,
    });
    expect(
      loadEngineConfig({
        ...BASE_ENVIRONMENT,
        REALTIME_AUTH_TIMEOUT_MS: "2500",
        REALTIME_MAX_LOSSY_FRAMES: "30",
      }).realtime,
    ).toMatchObject({ authTimeoutMilliseconds: 2_500, maximumLossyFrames: 30 });
    expect(() =>
      loadEngineConfig({ ...BASE_ENVIRONMENT, REALTIME_MAX_INBOUND_BYTES: "0" }),
    ).toThrow(ConfigurationError);
  });

  it("loads bounded internal transport and short-lived realtime ticket defaults", () => {
    expect(loadApiConfig(BASE_ENVIRONMENT)).toMatchObject({
      internal: {
        engineBaseUrl: "http://127.0.0.1:4100",
        requestTimeoutMilliseconds: 2_000,
      },
      realtime: { ticketTtlSeconds: 30 },
    });
    expect(loadEngineConfig(BASE_ENVIRONMENT)).toMatchObject({
      internal: {
        apiBaseUrl: "http://127.0.0.1:4000/api/v1",
        requestTimeoutMilliseconds: 2_000,
      },
    });
    expect(() => loadApiConfig({ ...BASE_ENVIRONMENT, REALTIME_TICKET_TTL_SECONDS: "61" })).toThrow(
      "Invalid api configuration: REALTIME_TICKET_TTL_SECONDS",
    );
  });

  it("requires an explicit Engine identity in production", () => {
    expect(() => loadEngineConfig(PRODUCTION_ENVIRONMENT)).toThrow(
      "Invalid engine configuration: ENGINE_INSTANCE_ID",
    );
    expect(
      loadEngineConfig({ ...PRODUCTION_ENVIRONMENT, ENGINE_INSTANCE_ID: "engine-production-1" }),
    ).toMatchObject({ instanceId: "engine-production-1", ownershipMode: "SINGLE" });
  });

  it("loads and validates the Engine broker timezone", () => {
    expect(
      loadEngineConfig({ ...BASE_ENVIRONMENT, BROKER_TIME_ZONE: "America/New_York" }),
    ).toMatchObject({ brokerTimeZone: "America/New_York" });
    expect(() =>
      loadEngineConfig({ ...BASE_ENVIRONMENT, BROKER_TIME_ZONE: "Not/A_Timezone" }),
    ).toThrow("Invalid engine configuration: BROKER_TIME_ZONE");
    const { BROKER_TIME_ZONE: _omitted, ...withoutBrokerTimeZone } = PRODUCTION_ENVIRONMENT;
    void _omitted;
    expect(() =>
      loadEngineConfig({ ...withoutBrokerTimeZone, ENGINE_INSTANCE_ID: "engine-production-1" }),
    ).toThrow("Invalid engine configuration: BROKER_TIME_ZONE");
  });

  it("allows harness tick ingest only locally or in test with the mock provider", () => {
    expect(loadEngineConfig(BASE_ENVIRONMENT).marketData.harnessIngest).toBe(false);
    expect(
      loadEngineConfig({ ...BASE_ENVIRONMENT, MARKET_DATA_HARNESS_INGEST: "true" }).marketData
        .harnessIngest,
    ).toBe(true);
    expect(() =>
      loadEngineConfig({
        ...BASE_ENVIRONMENT,
        MARKET_DATA_HARNESS_INGEST: "true",
        MARKET_DATA_PROVIDER: "biquote",
      }),
    ).toThrow("MARKET_DATA_HARNESS_INGEST");
    expect(() =>
      loadEngineConfig({ ...PRODUCTION_ENVIRONMENT, MARKET_DATA_HARNESS_INGEST: "true" }),
    ).toThrow("MARKET_DATA_HARNESS_INGEST");
    expect(() =>
      loadEngineConfig({
        ...PRODUCTION_ENVIRONMENT,
        APP_ENV: "staging",
        MARKET_DATA_PROVIDER: "mock",
        MARKET_DATA_HARNESS_INGEST: "true",
      }),
    ).toThrow("MARKET_DATA_HARNESS_INGEST");
  });

  it("rejects an unimplemented Engine ownership mode", () => {
    expect(() =>
      loadEngineConfig({ ...BASE_ENVIRONMENT, ENGINE_OWNERSHIP_MODE: "SHARDED" }),
    ).toThrow("Invalid engine configuration: ENGINE_OWNERSHIP_MODE");
  });

  it("loads explicit BiQuote configuration and the exact launch universe", () => {
    const config = loadEngineConfig({
      ...BASE_ENVIRONMENT,
      MARKET_DATA_PROVIDER: "biquote",
      BIQUOTE_HUB_URL: "https://market.example.test/hubs/tick",
      BIQUOTE_BASE_URL: "https://market.example.test",
    });
    expect(config.marketData).toMatchObject({
      provider: "biquote",
      biquote: {
        hubUrl: "https://market.example.test/hubs/tick",
        baseUrl: "https://market.example.test",
      },
    });
    expect(config.marketData.symbols).toHaveLength(30);
  });

  it("loads independently tunable market-data staleness thresholds by asset class", () => {
    expect(
      loadEngineConfig({
        ...BASE_ENVIRONMENT,
        MARKET_DATA_STALE_FOREX_MS: "10000",
        MARKET_DATA_STALE_METAL_MS: "20000",
        MARKET_DATA_STALE_INDEX_MS: "40000",
      }).marketData.staleAfterMillisecondsByAssetClass,
    ).toEqual({ FOREX: 10_000, METAL: 20_000, INDEX: 40_000 });
  });

  it("requires an explicit non-mock production provider and validates symbol config", () => {
    expect(() =>
      loadEngineConfig({
        ...PRODUCTION_ENVIRONMENT,
        ENGINE_INSTANCE_ID: "engine-production-1",
        MARKET_DATA_PROVIDER: undefined,
      }),
    ).toThrow("Invalid engine configuration: MARKET_DATA_PROVIDER");
    expect(() =>
      loadEngineConfig({
        ...PRODUCTION_ENVIRONMENT,
        ENGINE_INSTANCE_ID: "engine-production-1",
        MARKET_DATA_PROVIDER: "mock",
      }),
    ).toThrow("Invalid engine configuration: MARKET_DATA_PROVIDER");
    expect(() =>
      loadEngineConfig({ ...BASE_ENVIRONMENT, MARKET_DATA_SYMBOLS: "EURUSD,EURUSD" }),
    ).toThrow("Invalid engine configuration: MARKET_DATA_SYMBOLS");
    expect(() =>
      loadEngineConfig({ ...BASE_ENVIRONMENT, MARKET_DATA_SYMBOLS: "EURUSD,BTCUSD" }),
    ).toThrow("Invalid engine configuration: MARKET_DATA_SYMBOLS");
  });

  it("exposes only public frontend configuration", () => {
    const config = loadWebConfig({
      APP_ENV: "staging",
      NODE_ENV: "production",
      NEXT_PUBLIC_API_URL: "https://api.staging.example.test",
    });

    expect(config).toEqual({
      appEnv: "staging",
      nodeEnv: "production",
      appVersion: "development",
      apiUrl: "https://api.staging.example.test",
      port: LOCAL_PORTS.web,
      surface: "web",
    });
    expect("database" in config).toBe(false);
  });

  it("rejects non-canonical application environments without exposing values", () => {
    expect(() => loadApiConfig({ ...BASE_ENVIRONMENT, APP_ENV: "development" })).toThrow(
      ConfigurationError,
    );
  });

  it("rejects invalid infrastructure URLs", () => {
    expect(() => loadApiConfig({ ...BASE_ENVIRONMENT, DATABASE_URL: "not-a-url" })).toThrow(
      "Invalid api configuration: DATABASE_URL",
    );
  });

  it("loads centralized authentication security defaults", () => {
    const auth = loadApiConfig(BASE_ENVIRONMENT).auth;

    expect(auth.trader.secret).not.toBe(auth.admin.secret);
    expect(auth.support.secret).not.toBe(auth.trader.secret);
    expect(auth.support.secret).not.toBe(auth.admin.secret);
    expect(auth.admin).toMatchObject({
      accessTtlSeconds: 300,
      sessionTtlSeconds: 28_800,
      idleTtlSeconds: 900,
      preauthTtlSeconds: 300,
      reauthTtlSeconds: 300,
      maxActiveSessions: 2,
      totpPeriodSeconds: 30,
      totpDriftSteps: 1,
    });
    expect(Buffer.from(auth.trader.secret, "base64").length).toBeGreaterThanOrEqual(32);
    expect(Buffer.from(auth.admin.secret, "base64").length).toBeGreaterThanOrEqual(32);
    expect(Buffer.from(auth.support.secret, "base64").length).toBeGreaterThanOrEqual(32);
    expect(auth.support).toMatchObject({
      accessTtlSeconds: 600,
      sessionTtlSeconds: 43_200,
    });
    expect(Buffer.from(auth.admin.totpKeyring.current.keyBase64, "base64")).toHaveLength(32);
    expect(auth.admin.totpKeyring).toMatchObject({ current: { id: "k1" }, previous: [] });
  });

  it("[Rule 8] keeps Argon2id at or above the OWASP minimum cost and rejects weaker overrides", () => {
    expect(loadApiConfig(PRODUCTION_ENVIRONMENT).auth.argon2).toEqual({
      memoryKiB: 19_456,
      timeCost: 2,
      parallelism: 1,
    });
    for (const [key, value] of [
      ["ARGON2_MEMORY_KIB", "19455"],
      ["ARGON2_TIME_COST", "1"],
      ["ARGON2_PARALLELISM", "0"],
    ] as const) {
      expect(() => loadApiConfig({ ...PRODUCTION_ENVIRONMENT, [key]: value })).toThrow(key);
    }
  });

  it("rejects shared Trader/Admin signing credentials", () => {
    expect(() =>
      loadApiConfig({
        ...BASE_ENVIRONMENT,
        TRADER_JWT_SECRET: encoded("shared-signing-secret-that-is-long-enough"),
        ADMIN_JWT_SECRET: encoded("shared-signing-secret-that-is-long-enough"),
      }),
    ).toThrow("Invalid api configuration: ADMIN_JWT_SECRET");
  });

  it("rejects local authentication placeholders in production", () => {
    const localAuth = loadApiConfig(BASE_ENVIRONMENT).auth;
    expect(() =>
      loadApiConfig({
        ...PRODUCTION_ENVIRONMENT,
        TRADER_JWT_SECRET: localAuth.trader.secret,
        ADMIN_JWT_SECRET: localAuth.admin.secret,
        SUPPORT_JWT_SECRET: localAuth.support.secret,
        ADMIN_TOTP_ENCRYPTION_KEY: localAuth.admin.totpKeyring.current.keyBase64,
      }),
    ).toThrow("Invalid api configuration: authentication");
  });

  it("requires an explicit trusted proxy hop count outside local/test", () => {
    expect(loadApiConfig(BASE_ENVIRONMENT).trustedProxyHops).toBe(0);
    expect(loadApiConfig({ ...BASE_ENVIRONMENT, APP_ENV: "test" }).trustedProxyHops).toBe(0);
    const withoutHops = { ...PRODUCTION_ENVIRONMENT, TRUSTED_PROXY_HOPS: undefined };
    for (const appEnv of ["staging", "production"])
      expect(() => loadApiConfig({ ...withoutHops, APP_ENV: appEnv })).toThrow(
        "TRUSTED_PROXY_HOPS",
      );
    expect(loadApiConfig({ ...withoutHops, TRUSTED_PROXY_HOPS: "0" }).trustedProxyHops).toBe(0);
    expect(loadApiConfig(PRODUCTION_ENVIRONMENT).trustedProxyHops).toBe(1);
  });

  it("accepts a production configuration with distinct strong encoded keys and Secure cookies", () => {
    expect(loadApiConfig(PRODUCTION_ENVIRONMENT)).toMatchObject({
      appEnv: "production",
      cookies: { secure: true },
      auth: {
        trader: { audience: "propfirm-v2-trader" },
        admin: { audience: "propfirm-v2-admin" },
        support: { audience: "propfirm-v2-support" },
      },
    });
  });

  it("requires an explicit valid broker timezone in production", () => {
    const { BROKER_TIME_ZONE: _omitted, ...withoutBrokerTimeZone } = PRODUCTION_ENVIRONMENT;
    void _omitted;
    expect(() => loadApiConfig(withoutBrokerTimeZone)).toThrow(
      "Invalid api configuration: BROKER_TIME_ZONE",
    );
    expect(() =>
      loadApiConfig({ ...PRODUCTION_ENVIRONMENT, BROKER_TIME_ZONE: "Not/A_Timezone" }),
    ).toThrow("Invalid api configuration: BROKER_TIME_ZONE");
  });

  it.each([
    [
      "weak Trader secret",
      { TRADER_JWT_SECRET: Buffer.alloc(32, 7).toString("base64") },
      "TRADER_JWT_SECRET",
    ],
    [
      "weak Admin secret",
      { ADMIN_JWT_SECRET: Buffer.alloc(32, 9).toString("base64") },
      "ADMIN_JWT_SECRET",
    ],
    [
      "weak Support secret",
      { SUPPORT_JWT_SECRET: Buffer.alloc(32, 11).toString("base64") },
      "SUPPORT_JWT_SECRET",
    ],
    [
      "short Trader secret",
      { TRADER_JWT_SECRET: Buffer.alloc(31, 7).toString("base64") },
      "TRADER_JWT_SECRET",
    ],
    ["malformed Admin secret", { ADMIN_JWT_SECRET: "not-base64***" }, "ADMIN_JWT_SECRET"],
    [
      "shared Trader/Admin secret",
      {
        TRADER_JWT_SECRET: encoded("shared-production-signing-key-material"),
        ADMIN_JWT_SECRET: encoded("shared-production-signing-key-material"),
      },
      "ADMIN_JWT_SECRET",
    ],
    ["shared audience", { ADMIN_JWT_AUDIENCE: "propfirm-v2-trader" }, "ADMIN_JWT_AUDIENCE"],
    [
      "shared Support audience",
      { SUPPORT_JWT_AUDIENCE: "propfirm-v2-admin" },
      "SUPPORT_JWT_AUDIENCE",
    ],
    [
      "malformed TOTP key",
      { ADMIN_TOTP_ENCRYPTION_KEY: "not-base64***" },
      "ADMIN_TOTP_ENCRYPTION_KEY",
    ],
    [
      "short TOTP key",
      { ADMIN_TOTP_ENCRYPTION_KEY: Buffer.alloc(31, 3).toString("base64") },
      "ADMIN_TOTP_ENCRYPTION_KEY",
    ],
    [
      "weak TOTP key",
      { ADMIN_TOTP_ENCRYPTION_KEY: Buffer.alloc(32).toString("base64") },
      "ADMIN_TOTP_ENCRYPTION_KEY",
    ],
    ["insecure cookie", { COOKIE_SECURE: "false" }, "COOKIE_SECURE"],
  ] as const)("rejects production %s", (_label, change, path) => {
    expect(() => loadApiConfig({ ...PRODUCTION_ENVIRONMENT, ...change })).toThrow(
      `Invalid api configuration: ${path}`,
    );
  });

  it("loads only the database settings required by migration and test tooling", () => {
    expect(loadDatabaseToolingConfig(DATABASE_TOOLING_ENVIRONMENT)).toEqual({
      appEnv: "local",
      databaseUrl: BASE_ENVIRONMENT.DATABASE_URL,
      allowDestructiveTestDatabase: false,
      migrationMode: "apply",
      migrationDeploymentContext: "local",
      migrationLockTimeoutSeconds: 120,
    });
  });

  it("rejects non-PostgreSQL database tooling URLs", () => {
    expect(() =>
      loadDatabaseToolingConfig({
        APP_ENV: "test",
        DATABASE_URL: "redis://localhost:6380",
        MIGRATION_MODE: "apply",
        MIGRATION_DEPLOYMENT_CONTEXT: "test",
      }),
    ).toThrow("Invalid database tooling configuration: DATABASE_URL");
  });

  it.each(["local", "test", "staging"] as const)(
    "allows migration apply in the matching %s deployment context",
    (appEnv) => {
      expect(
        loadDatabaseToolingConfig({
          APP_ENV: appEnv,
          DATABASE_URL: BASE_ENVIRONMENT.DATABASE_URL,
          MIGRATION_MODE: "apply",
          MIGRATION_DEPLOYMENT_CONTEXT: appEnv,
        }),
      ).toMatchObject({
        appEnv,
        migrationMode: "apply",
        migrationDeploymentContext: appEnv,
      });
    },
  );

  it("rejects a migration deployment context that does not match APP_ENV", () => {
    expect(() =>
      loadDatabaseToolingConfig({
        ...DATABASE_TOOLING_ENVIRONMENT,
        MIGRATION_DEPLOYMENT_CONTEXT: "staging",
      }),
    ).toThrow("Invalid database tooling configuration: MIGRATION_DEPLOYMENT_CONTEXT");
  });

  it("rejects production migration tooling without explicit production context", () => {
    expect(() =>
      loadDatabaseToolingConfig({
        APP_ENV: "production",
        DATABASE_URL: BASE_ENVIRONMENT.DATABASE_URL,
        MIGRATION_MODE: "apply",
      }),
    ).toThrow("Invalid database tooling configuration: MIGRATION_DEPLOYMENT_CONTEXT");
  });

  it("accepts production apply only with explicit matching production context", () => {
    expect(
      loadDatabaseToolingConfig({
        APP_ENV: "production",
        DATABASE_URL: BASE_ENVIRONMENT.DATABASE_URL,
        MIGRATION_MODE: "apply",
        MIGRATION_DEPLOYMENT_CONTEXT: "production",
      }),
    ).toMatchObject({
      appEnv: "production",
      migrationMode: "apply",
      migrationDeploymentContext: "production",
    });
  });

  it("rejects an invalid migration mode", () => {
    expect(() =>
      loadDatabaseToolingConfig({
        ...DATABASE_TOOLING_ENVIRONMENT,
        MIGRATION_MODE: "deploy",
      }),
    ).toThrow("Invalid database tooling configuration: MIGRATION_MODE");
  });
});

describe("public realtime configuration", () => {
  it("defaults to same-origin and validates explicit local and secure deployment URLs", () => {
    expect(loadPublicRealtimeConfig({}).url).toBe("");
    expect(
      loadPublicRealtimeConfig({ NEXT_PUBLIC_REALTIME_URL: "ws://localhost:4100/realtime" }).url,
    ).toBe("ws://localhost:4100/realtime");
    expect(
      loadPublicRealtimeConfig({
        APP_ENV: "production",
        NEXT_PUBLIC_REALTIME_URL: "wss://trader.example.test/realtime",
      }).url,
    ).toBe("wss://trader.example.test/realtime");
    expect(loadPublicRealtimeConfig({ APP_ENV: "production" }).url).toBe("");
    for (const APP_ENV of ["staging", "production"]) {
      expect(() =>
        loadPublicRealtimeConfig({
          APP_ENV,
          NEXT_PUBLIC_REALTIME_URL: "ws://localhost:4100/realtime",
        }),
      ).toThrow(/WSS/);
    }
  });

  it("rejects credentials, query strings, fragments, wrong paths and non-WebSocket URLs", () => {
    for (const url of [
      "https://trader.example.test/realtime",
      "wss://user:secret@trader.example.test/realtime",
      "wss://trader.example.test/realtime?ticket=secret",
      "wss://trader.example.test/realtime#secret",
      "wss://trader.example.test/other",
      "invalid",
    ]) {
      expect(() => loadPublicRealtimeConfig({ NEXT_PUBLIC_REALTIME_URL: url })).toThrow(
        /NEXT_PUBLIC_REALTIME_URL/,
      );
    }
  });

  it("keeps display freshness configurable per asset class and rejects invalid thresholds", () => {
    expect(
      loadPublicRealtimeConfig({ NEXT_PUBLIC_MARKET_DATA_STALE_METAL_MS: "5000" })
        .staleMilliseconds,
    ).toEqual({ FOREX: 30000, METAL: 5000, INDEX: 30000 });
    expect(() => loadPublicRealtimeConfig({ NEXT_PUBLIC_MARKET_DATA_STALE_FOREX_MS: "0" })).toThrow(
      /NEXT_PUBLIC_MARKET_DATA_STALE_FOREX_MS/,
    );
  });

  it.each(["local", "test"])("preserves mock market data in %s", (APP_ENV) => {
    expect(
      loadEngineConfig({ ...BASE_ENVIRONMENT, APP_ENV, MARKET_DATA_PROVIDER: "mock" }).marketData
        .provider,
    ).toBe("mock");
    expect(
      loadEngineConfig({ ...BASE_ENVIRONMENT, APP_ENV, MARKET_DATA_PROVIDER: "biquote" }).marketData
        .provider,
    ).toBe("biquote");
  });
});

describe("P-02 payout chain reconciliation configuration (D-45)", () => {
  it("defaults to free public chain data sources with per-chain confirmations", () => {
    const { payoutReconciliation } = loadApiConfig(BASE_ENVIRONMENT);
    expect(payoutReconciliation.chains.BTC).toEqual({
      baseUrl: "https://mempool.space/api",
      apiKey: null,
      confirmations: 2,
      firmWallet: null,
    });
    expect(payoutReconciliation.chains.TRON.baseUrl).toBe("https://api.trongrid.io");
    expect(payoutReconciliation.chains.TRON.confirmations).toBe(20);
    expect(payoutReconciliation.chains.ETHEREUM.confirmations).toBe(12);
    expect(payoutReconciliation.chains.BSC.confirmations).toBe(15);
    expect(payoutReconciliation).toMatchObject({
      batchSize: 10,
      graceSeconds: 86_400,
      baseBackoffSeconds: 60,
      maxBackoffSeconds: 3_600,
      requestTimeoutMilliseconds: 8_000,
    });
    expect(loadWorkerConfig(BASE_ENVIRONMENT).payoutReconciliation.intervalMilliseconds).toBe(
      60_000,
    );
  });
  it("lets an operator swap in a paid provider, a key and a pinned firm wallet", () => {
    const config = loadApiConfig({
      ...BASE_ENVIRONMENT,
      PAYOUT_TRON_API_URL: "https://tron.paid.example/",
      PAYOUT_TRON_API_KEY: "  trongrid-key  ",
      PAYOUT_TRON_CONFIRMATIONS: "27",
      PAYOUT_FIRM_WALLET_TRON: "TFirmWalletFixture",
      PAYOUT_BSC_RPC_API_KEY: "",
    });
    expect(config.payoutReconciliation.chains.TRON).toEqual({
      baseUrl: "https://tron.paid.example",
      apiKey: "trongrid-key",
      confirmations: 27,
      firmWallet: "TFirmWalletFixture",
    });
    expect(config.payoutReconciliation.chains.BSC.apiKey).toBeNull();
  });
  it("P-06: refuses production without the firm wallet of every payout rail, naming only the missing keys", () => {
    const keys = Object.keys(FIRM_WALLET_FIXTURES);
    const withoutWallets = Object.fromEntries(
      Object.entries(PRODUCTION_ENVIRONMENT).filter(([name]) => !keys.includes(name)),
    );
    expect(() => loadApiConfig(withoutWallets)).toThrow(
      `Invalid api configuration: ${keys.join(", ")}`,
    );
    for (const missing of keys) {
      for (const empty of [undefined, "", "   "]) {
        let caught: unknown;
        try {
          loadApiConfig({ ...PRODUCTION_ENVIRONMENT, [missing]: empty });
        } catch (error) {
          caught = error;
        }
        expect(caught, missing).toBeInstanceOf(ConfigurationError);
        const error = caught as ConfigurationError;
        expect(error.message).toBe(`Invalid api configuration: ${missing}`);
        expect(error.issueMessages).toEqual([
          `${missing}: Production requires the firm wallet of every payout rail`,
        ]);
        for (const value of Object.values(FIRM_WALLET_FIXTURES)) {
          expect(error.message).not.toContain(value);
          expect(error.issueMessages.join("\n")).not.toContain(value);
        }
      }
    }
    expect(loadApiConfig(PRODUCTION_ENVIRONMENT).payoutReconciliation.chains).toMatchObject({
      BTC: { firmWallet: FIRM_WALLET_FIXTURES.PAYOUT_FIRM_WALLET_BTC },
      TRON: { firmWallet: FIRM_WALLET_FIXTURES.PAYOUT_FIRM_WALLET_TRON },
      ETHEREUM: { firmWallet: FIRM_WALLET_FIXTURES.PAYOUT_FIRM_WALLET_ETHEREUM },
      BSC: { firmWallet: FIRM_WALLET_FIXTURES.PAYOUT_FIRM_WALLET_BSC },
    });
  });
  it("P-06: leaves staging, local and test free to run without firm wallets (unchanged)", () => {
    const keys = Object.keys(FIRM_WALLET_FIXTURES);
    const withoutWallets = Object.fromEntries(
      Object.entries(PRODUCTION_ENVIRONMENT).filter(([name]) => !keys.includes(name)),
    );
    expect(
      loadApiConfig({ ...withoutWallets, APP_ENV: "staging" }).payoutReconciliation.chains.BTC
        .firmWallet,
    ).toBeNull();
    for (const APP_ENV of ["local", "test"])
      expect(
        loadApiConfig({ ...BASE_ENVIRONMENT, APP_ENV }).payoutReconciliation.chains.TRON.firmWallet,
      ).toBeNull();
  });
  it.each([
    ["PAYOUT_BTC_CONFIRMATIONS", "0"],
    ["PAYOUT_ETHEREUM_CONFIRMATIONS", "1001"],
    ["PAYOUT_RECONCILIATION_BATCH_SIZE", "51"],
    ["PAYOUT_RECONCILIATION_GRACE_SECONDS", "0"],
    ["PAYOUT_CHAIN_REQUEST_TIMEOUT_MS", "30001"],
    ["PAYOUT_TRON_API_URL", "not a url"],
  ])("rejects an unsafe %s=%s", (field, value) => {
    expect(() => loadApiConfig({ ...BASE_ENVIRONMENT, [field]: value })).toThrow(
      `Invalid api configuration: ${field}`,
    );
  });
  it("bounds the Worker interval", () => {
    expect(() =>
      loadWorkerConfig({ ...BASE_ENVIRONMENT, PAYOUT_RECONCILIATION_INTERVAL_MS: "1000" }),
    ).toThrow("Invalid worker configuration: PAYOUT_RECONCILIATION_INTERVAL_MS");
  });
  it("L-02: schedules the Worker's privacy jobs and bounds the interval", () => {
    expect(loadWorkerConfig(BASE_ENVIRONMENT).privacyJobs.intervalMilliseconds).toBe(60_000);
    expect(
      loadWorkerConfig({ ...BASE_ENVIRONMENT, PRIVACY_JOB_INTERVAL_MS: "120000" }).privacyJobs
        .intervalMilliseconds,
    ).toBe(120_000);
    expect(() =>
      loadWorkerConfig({ ...BASE_ENVIRONMENT, PRIVACY_JOB_INTERVAL_MS: "1000" }),
    ).toThrow("Invalid worker configuration: PRIVACY_JOB_INTERVAL_MS");
  });
  it("requires HTTPS chain data sources outside local and test", () => {
    expect(loadApiConfig(PRODUCTION_ENVIRONMENT).payoutReconciliation.chains.ETHEREUM.baseUrl).toBe(
      "https://ethereum-rpc.publicnode.com",
    );
    expect(() =>
      loadApiConfig({ ...PRODUCTION_ENVIRONMENT, PAYOUT_BSC_RPC_URL: "http://bsc.example.test" }),
    ).toThrow("Invalid api configuration: PAYOUT_BSC_RPC_URL");
    expect(
      loadApiConfig({ ...BASE_ENVIRONMENT, PAYOUT_BSC_RPC_URL: "http://127.0.0.1:8545" })
        .payoutReconciliation.chains.BSC.baseUrl,
    ).toBe("http://127.0.0.1:8545");
  });
});

describe("F-03 sanctions/PEP screening adapter (D-42)", () => {
  it("defaults to the pass-through stub in local and test and to the manual attestation elsewhere", () => {
    expect(loadApiConfig(BASE_ENVIRONMENT).compliance.sanctionsScreening.adapter).toBe("stub");
    expect(
      loadApiConfig({ ...BASE_ENVIRONMENT, APP_ENV: "local", NODE_ENV: "development" }).compliance
        .sanctionsScreening.adapter,
    ).toBe("stub");
    expect(loadApiConfig(PRODUCTION_ENVIRONMENT).compliance.sanctionsScreening.adapter).toBe(
      "manual",
    );
  });
  it("accepts an explicit adapter and rejects an unknown one", () => {
    expect(
      loadApiConfig({ ...BASE_ENVIRONMENT, SANCTIONS_SCREENING_ADAPTER: "manual" }).compliance
        .sanctionsScreening.adapter,
    ).toBe("manual");
    expect(
      loadApiConfig({ ...PRODUCTION_ENVIRONMENT, SANCTIONS_SCREENING_ADAPTER: "stub" }).compliance
        .sanctionsScreening.adapter,
    ).toBe("stub");
    expect(() =>
      loadApiConfig({ ...BASE_ENVIRONMENT, SANCTIONS_SCREENING_ADAPTER: "vendor" }),
    ).toThrow("Invalid api configuration: SANCTIONS_SCREENING_ADAPTER");
  });
});
