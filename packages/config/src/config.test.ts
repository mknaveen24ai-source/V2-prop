import { describe, expect, it } from "vitest";
import { loadDatabaseToolingConfig } from "./database-tooling.js";
import { ConfigurationError, LOCAL_PORTS } from "./environment.js";
import { loadWebConfig } from "./public.js";
import { loadApiConfig, loadEngineConfig, loadWorkerConfig } from "./server.js";
import type { RawEnvironment } from "./raw-environment.js";

const BASE_ENVIRONMENT = {
  APP_ENV: "local",
  NODE_ENV: "development",
  DATABASE_URL: "postgresql://propfirm_v2:local@localhost:5433/propfirm_v2",
  REDIS_URL: "redis://localhost:6380",
} satisfies RawEnvironment;

const encoded = (value: string): string => Buffer.from(value, "utf8").toString("base64");
const PRODUCTION_ENVIRONMENT = {
  ...BASE_ENVIRONMENT,
  APP_ENV: "production",
  NODE_ENV: "production",
  COOKIE_SECURE: "true",
  BROKER_TIME_ZONE: "America/New_York",
  TRADER_JWT_SECRET: encoded("production-trader-jwt-key-material-v1"),
  ADMIN_JWT_SECRET: encoded("production-admin-jwt-key-material-v1"),
  SUPPORT_JWT_SECRET: encoded("production-support-jwt-key-material-v1"),
  INTERNAL_SERVICE_AUTH_SECRET: encoded("production-internal-service-key-v1"),
  ENGINE_INTERNAL_URL: "https://engine.internal.example",
  API_INTERNAL_URL: "https://api.internal.example/api/v1",
  ADMIN_TOTP_ENCRYPTION_KEY: encoded("production-admin-totp-key-v1!!!!"),
  MARKET_DATA_PROVIDER: "biquote",
  BIQUOTE_BASE_URL: "https://biquote.example.test",
  PAYMENT_PROVIDER: "btcpay",
  BTCPAY_URL: "https://payments.example.test",
  BTCPAY_STORE_ID: "production-store",
  BTCPAY_API_KEY: "production-api-key",
  BTCPAY_WEBHOOK_SECRET: "production-webhook-secret",
  ENABLED_PAYMENT_NETWORKS: "BTC:BITCOIN_MAINNET,USDT:TRON_TRC20,USDT:POLYGON_POS",
} satisfies RawEnvironment;

const DATABASE_TOOLING_ENVIRONMENT = {
  APP_ENV: "local",
  DATABASE_URL: BASE_ENVIRONMENT.DATABASE_URL,
  MIGRATION_MODE: "apply",
  MIGRATION_DEPLOYMENT_CONTEXT: "local",
} satisfies RawEnvironment;

describe("typed runtime configuration", () => {
  it("loads production BTCPay configuration with exact documented network mappings", () => {
    expect(loadApiConfig(PRODUCTION_ENVIRONMENT).payment).toEqual({
      provider: "btcpay",
      enabledNetworks: ["BTC:BITCOIN_MAINNET", "USDT:TRON_TRC20", "USDT:POLYGON_POS"],
      paymentMethodIds: {
        "BTC:BITCOIN_MAINNET": "BTC-CHAIN",
        "USDT:TRON_TRC20": "USDT-TRON",
        "USDT:POLYGON_POS": "USDT-Polygon",
        "USDT:BSC_BEP20": null,
      },
      requestTimeoutMilliseconds: 10_000,
      webhookMaximumBodyBytes: 65_536,
      btcPay: {
        baseUrl: "https://payments.example.test",
        storeId: "production-store",
        apiKey: "production-api-key",
        webhookSecret: "production-webhook-secret",
      },
    });
  });

  it.each(["BTCPAY_URL", "BTCPAY_STORE_ID", "BTCPAY_API_KEY", "BTCPAY_WEBHOOK_SECRET"])(
    "requires %s whenever BTCPay mode is selected",
    (field) => {
      expect(() => loadApiConfig({ ...PRODUCTION_ENVIRONMENT, [field]: undefined })).toThrow(
        `Invalid api configuration: ${field}`,
      );
    },
  );

  it("allows deterministic mock payments in test and rejects mock in production", () => {
    expect(
      loadApiConfig({ ...BASE_ENVIRONMENT, APP_ENV: "test", NODE_ENV: "test" }).payment.provider,
    ).toBe("mock");
    expect(() => loadApiConfig({ ...PRODUCTION_ENVIRONMENT, PAYMENT_PROVIDER: "mock" })).toThrow(
      "Invalid api configuration: PAYMENT_PROVIDER",
    );
  });

  it("requires explicit production networks and validates the canonical unique registry", () => {
    expect(() =>
      loadApiConfig({ ...PRODUCTION_ENVIRONMENT, ENABLED_PAYMENT_NETWORKS: undefined }),
    ).toThrow("Invalid api configuration: ENABLED_PAYMENT_NETWORKS");
    for (const networks of ["USDT:ETHEREUM", "BTC:BITCOIN_MAINNET,BTC:BITCOIN_MAINNET", ""]) {
      expect(() =>
        loadApiConfig({ ...BASE_ENVIRONMENT, ENABLED_PAYMENT_NETWORKS: networks }),
      ).toThrow("Invalid api configuration: ENABLED_PAYMENT_NETWORKS");
    }
  });

  it("keeps BSC disabled without an explicit verified provider method ID", () => {
    const disabled = loadApiConfig({
      ...BASE_ENVIRONMENT,
      ENABLED_PAYMENT_NETWORKS: "USDT:BSC_BEP20",
    }).payment;
    expect(disabled.enabledNetworks).toEqual([]);
    expect(disabled.paymentMethodIds["USDT:BSC_BEP20"]).toBeNull();

    const enabled = loadApiConfig({
      ...BASE_ENVIRONMENT,
      ENABLED_PAYMENT_NETWORKS: "USDT:BSC_BEP20",
      BTCPAY_BSC_BEP20_PAYMENT_METHOD_ID: "verified-provider-bsc-id",
    }).payment;
    expect(enabled.enabledNetworks).toEqual(["USDT:BSC_BEP20"]);
    expect(enabled.paymentMethodIds["USDT:BSC_BEP20"]).toBe("verified-provider-bsc-id");
  });

  it("bounds the BTCPay request timeout at ten seconds", () => {
    expect(
      loadApiConfig({ ...BASE_ENVIRONMENT, BTCPAY_REQUEST_TIMEOUT_MS: "2500" }).payment
        .requestTimeoutMilliseconds,
    ).toBe(2_500);
    expect(() =>
      loadApiConfig({ ...BASE_ENVIRONMENT, BTCPAY_REQUEST_TIMEOUT_MS: "10001" }),
    ).toThrow("Invalid api configuration: BTCPAY_REQUEST_TIMEOUT_MS");
  });

  it("loads explicit execution cost configuration without Number conversion of prices", () => {
    expect(
      loadEngineConfig({
        ...BASE_ENVIRONMENT,
        EXECUTION_SPREAD_MARKUP_POINTS: "0.02",
        EXECUTION_ADVERSE_SLIPPAGE_POINTS: "0.01",
        EXECUTION_COMMISSION: "1.25",
        EXECUTION_MAX_OPEN_POSITIONS: "6",
      }).execution,
    ).toEqual({
      spreadMarkupPoints: "0.02",
      adverseSlippagePoints: "0.01",
      commission: "1.25",
      maxOpenPositions: 6,
    });
    for (const field of [
      "EXECUTION_SPREAD_MARKUP_POINTS",
      "EXECUTION_ADVERSE_SLIPPAGE_POINTS",
      "EXECUTION_COMMISSION",
      "EXECUTION_MAX_OPEN_POSITIONS",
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
      allowedOrigins: ["http://localhost:3000", "http://localhost:3001"],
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
    expect(Buffer.from(auth.admin.totpEncryptionKey, "base64")).toHaveLength(32);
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
    expect(() =>
      loadApiConfig({
        ...BASE_ENVIRONMENT,
        APP_ENV: "production",
        NODE_ENV: "production",
        BROKER_TIME_ZONE: "America/New_York",
        BIQUOTE_BASE_URL: "https://biquote.example.test",
      }),
    ).toThrow("Invalid api configuration: authentication");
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
