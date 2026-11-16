import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ConfigurationError } from "./environment.js";
import {
  NOWPAYMENTS_IPN_PATH,
  NOWPAYMENTS_IPN_SIGNATURE_PROFILES,
  parseNowPaymentsPayCurrencies,
} from "./nowpayments.js";
import { loadApiConfig } from "./server.js";
import type { RawEnvironment } from "./raw-environment.js";

// NP-A12: NOWPayments configuration rejections. Every value below is synthetic.
const fixtureKey = (label: string): string =>
  createHash("sha256").update(`prop-venturas-nowpayments-fixture:${label}`).digest("base64");

const DEPLOYED = {
  APP_ENV: "production",
  NODE_ENV: "production",
  DATABASE_URL: "postgresql://propfirm_v2:fixture@db.internal.example:5432/propfirm_v2",
  REDIS_URL: "redis://redis.internal.example:6379",
  COOKIE_SECURE: "true",
  BROKER_TIME_ZONE: "UTC",
  TRADER_JWT_SECRET: fixtureKey("TRADER_JWT_SECRET"),
  ADMIN_JWT_SECRET: fixtureKey("ADMIN_JWT_SECRET"),
  SUPPORT_JWT_SECRET: fixtureKey("SUPPORT_JWT_SECRET"),
  ADMIN_TOTP_ENCRYPTION_KEY: fixtureKey("ADMIN_TOTP_ENCRYPTION_KEY"),
  KYC_DATA_ENCRYPTION_KEY_BASE64: fixtureKey("KYC_DATA_ENCRYPTION_KEY_BASE64"),
  PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64: fixtureKey("PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64"),
  IDENTITY_LINKAGE_HMAC_KEY_BASE64: fixtureKey("IDENTITY_LINKAGE_HMAC_KEY_BASE64"),
  DSAR_EXPORT_ENCRYPTION_KEY_BASE64: fixtureKey("DSAR_EXPORT_ENCRYPTION_KEY_BASE64"),
  DSAR_EXPORT_STORAGE_ROOT: "/srv/prop-venturas/private/exports",
  KYC_PRIVATE_STORAGE_ROOT: "/srv/prop-venturas/private/kyc",
  INTERNAL_SERVICE_AUTH_SECRET: fixtureKey("INTERNAL_SERVICE_AUTH_SECRET"),
  ENGINE_INTERNAL_URL: "https://engine.internal.example",
  API_INTERNAL_URL: "https://api.internal.example/api/v1",
  TRUSTED_PROXY_HOPS: "1",
  MARKET_DATA_PROVIDER: "biquote",
  // P-06: valid-format, unspendable placeholder firm wallets (zero/burn), never real ones.
  PAYOUT_FIRM_WALLET_BTC: "1111111111111111111114oLvT2",
  PAYOUT_FIRM_WALLET_TRON: "T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb",
  PAYOUT_FIRM_WALLET_ETHEREUM: "0x000000000000000000000000000000000000dEaD",
  PAYOUT_FIRM_WALLET_BSC: "0x000000000000000000000000000000000000dEaD",
  BIQUOTE_BASE_URL: "https://biquote.example.test",
  AUTH_EMAIL_PROVIDER: "resend",
  AUTH_EMAIL_FROM: "security@example.test",
  RESEND_API_KEY: "re_fixture_only",
  AUTH_EMAIL_ENCRYPTION_KEY_BASE64: fixtureKey("AUTH_EMAIL_ENCRYPTION_KEY_BASE64"),
  TRADER_APP_ORIGIN: "https://trader.example.test",
  ADMIN_APP_ORIGIN: "https://admin.example.test",
  SUPPORT_APP_ORIGIN: "https://support.example.test",
  CORS_ALLOWED_ORIGINS:
    "https://trader.example.test,https://admin.example.test,https://support.example.test",
  PAYMENT_PROVIDER: "nowpayments",
  NOWPAYMENTS_API_KEY: "synthetic-np-api-key-0001",
  NOWPAYMENTS_IPN_SECRET: "synthetic-np-ipn-secret-0001",
  NOWPAYMENTS_IPN_CALLBACK_URL: "https://api.example.test/api/v1/webhooks/payments/nowpayments",
  NOWPAYMENTS_SUCCESS_URL: "https://trader.example.test/checkout/success",
  NOWPAYMENTS_CANCEL_URL: "https://trader.example.test/checkout/cancel",
} satisfies RawEnvironment;

const LOCAL = {
  APP_ENV: "local",
  NODE_ENV: "development",
  DATABASE_URL: "postgresql://propfirm_v2:local@localhost:5433/propfirm_v2",
  REDIS_URL: "redis://localhost:6380",
} satisfies RawEnvironment;

const CREATE_READY = {
  ...DEPLOYED,
  NOWPAYMENTS_CREATE_ENABLED: "true",
  NOWPAYMENTS_PAY_CURRENCIES: "btc:BTC:BITCOIN_MAINNET,usdttrc20:USDT:TRON_TRC20",
} satisfies RawEnvironment;

function failure(environment: RawEnvironment): ConfigurationError {
  try {
    loadApiConfig(environment);
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigurationError);
    return error as ConfigurationError;
  }
  throw new Error("expected the configuration to be refused");
}

const fieldsOf = (environment: RawEnvironment): string =>
  failure(environment).message.replace(/^Invalid api configuration: /, "");

describe("NP-A12 NOWPayments production configuration", () => {
  it("boots production without a pinned signature profile or listing credentials (NP-R1, NP-R3)", () => {
    const config = loadApiConfig(DEPLOYED).payment.nowpayments;
    expect(config.ipnSignatureProfile).toBeNull();
    expect(config.authEmail).toBeNull();
    expect(config.createEnabled).toBe(false);
  });

  it("boots production with creation enabled once the allowlist is present", () => {
    const config = loadApiConfig(CREATE_READY).payment.nowpayments;
    expect(config.createEnabled).toBe(true);
    expect(config.payCurrencies.map((entry) => entry.code)).toEqual(["btc", "usdttrc20"]);
  });

  it("refuses creation without an accepted coin allowlist, empty or missing", () => {
    expect(fieldsOf({ ...DEPLOYED, NOWPAYMENTS_CREATE_ENABLED: "true" })).toBe(
      "NOWPAYMENTS_PAY_CURRENCIES",
    );
    expect(
      fieldsOf({
        ...DEPLOYED,
        NOWPAYMENTS_CREATE_ENABLED: "true",
        NOWPAYMENTS_PAY_CURRENCIES: " ",
      }),
    ).toBe("NOWPAYMENTS_PAY_CURRENCIES");
  });

  it("accepts listing credentials only as an email and password pair", () => {
    const withBoth = loadApiConfig({
      ...DEPLOYED,
      NOWPAYMENTS_AUTH_EMAIL: "merchant@example.test",
      NOWPAYMENTS_AUTH_PASSWORD: "synthetic-password",
    }).payment.nowpayments;
    expect(withBoth.authEmail).toBe("merchant@example.test");
    expect(fieldsOf({ ...DEPLOYED, NOWPAYMENTS_AUTH_EMAIL: "merchant@example.test" })).toBe(
      "NOWPAYMENTS_AUTH_PASSWORD",
    );
    expect(fieldsOf({ ...DEPLOYED, NOWPAYMENTS_AUTH_PASSWORD: "synthetic-password" })).toBe(
      "NOWPAYMENTS_AUTH_EMAIL",
    );
  });

  it("rejects short, missing and shared secrets", () => {
    expect(fieldsOf({ ...DEPLOYED, NOWPAYMENTS_API_KEY: "short" })).toBe("NOWPAYMENTS_API_KEY");
    expect(fieldsOf({ ...DEPLOYED, NOWPAYMENTS_IPN_SECRET: "short" })).toBe(
      "NOWPAYMENTS_IPN_SECRET",
    );
    expect(fieldsOf({ ...DEPLOYED, NOWPAYMENTS_API_KEY: undefined })).toBe("NOWPAYMENTS_API_KEY");
    expect(fieldsOf({ ...DEPLOYED, NOWPAYMENTS_IPN_SECRET: undefined })).toBe(
      "NOWPAYMENTS_IPN_SECRET",
    );
    expect(fieldsOf({ ...DEPLOYED, NOWPAYMENTS_IPN_SECRET: DEPLOYED.NOWPAYMENTS_API_KEY })).toBe(
      "NOWPAYMENTS_IPN_SECRET",
    );
  });

  it("requires HTTPS public URLs in production", () => {
    for (const field of [
      "NOWPAYMENTS_IPN_CALLBACK_URL",
      "NOWPAYMENTS_SUCCESS_URL",
      "NOWPAYMENTS_CANCEL_URL",
      "NOWPAYMENTS_PARTIALLY_PAID_URL",
    ] as const) {
      const insecure =
        field === "NOWPAYMENTS_IPN_CALLBACK_URL"
          ? `http://api.example.test${NOWPAYMENTS_IPN_PATH}`
          : "http://trader.example.test/checkout";
      expect(fieldsOf({ ...DEPLOYED, [field]: insecure }), field).toBe(field);
    }
    expect(
      fieldsOf({
        ...DEPLOYED,
        NOWPAYMENTS_SUCCESS_URL: "https://localhost:3000/checkout/success",
      }),
    ).toBe("NOWPAYMENTS_SUCCESS_URL");
    expect(
      fieldsOf({ ...DEPLOYED, NOWPAYMENTS_SUCCESS_URL: "https://user:pw@trader.example.test/x" }),
    ).toBe("NOWPAYMENTS_SUCCESS_URL");
  });

  it("requires the callback to end with the fixed IPN route and carry no query", () => {
    for (const url of [
      "https://api.example.test/api/v1/webhooks/payments/plisio",
      "https://api.example.test/api/v1/webhooks/payments",
      "https://api.example.test/api/v1/webhooks/payments/nowpayments/extra",
      "https://api.example.test/api/v1/webhooks/payments/nowpayments?token=x",
    ]) {
      expect(fieldsOf({ ...DEPLOYED, NOWPAYMENTS_IPN_CALLBACK_URL: url }), url).toBe(
        "NOWPAYMENTS_IPN_CALLBACK_URL",
      );
    }
  });

  it("allows only the production API origin in production", () => {
    expect(
      loadApiConfig({ ...DEPLOYED, NOWPAYMENTS_API_BASE_URL: "https://api.nowpayments.io/" })
        .payment.nowpayments.baseUrl,
    ).toBe("https://api.nowpayments.io");
    for (const base of [
      "https://api-sandbox.nowpayments.io",
      "http://api.nowpayments.io",
      "https://api.nowpayments.io.evil.example",
      "https://api.nowpayments.io:8443",
      "https://evil.example",
      "https://api.nowpayments.io/v1",
      "https://user:pw@api.nowpayments.io",
      "https://api.nowpayments.io?x=1",
    ]) {
      expect(fieldsOf({ ...DEPLOYED, NOWPAYMENTS_API_BASE_URL: base }), base).toBe(
        "NOWPAYMENTS_API_BASE_URL",
      );
    }
  });

  it("allows the sandbox origin in staging but not an arbitrary host", () => {
    const staging = { ...DEPLOYED, APP_ENV: "staging" };
    expect(
      loadApiConfig({ ...staging, NOWPAYMENTS_API_BASE_URL: "https://api-sandbox.nowpayments.io" })
        .payment.nowpayments.baseUrl,
    ).toBe("https://api-sandbox.nowpayments.io");
    expect(fieldsOf({ ...staging, NOWPAYMENTS_API_BASE_URL: "https://evil.example" })).toBe(
      "NOWPAYMENTS_API_BASE_URL",
    );
  });

  it("allows plain http fake servers only in local and test", () => {
    const local = {
      ...LOCAL,
      PAYMENT_PROVIDER: "nowpayments",
      NOWPAYMENTS_API_BASE_URL: "http://127.0.0.1:9999",
      NOWPAYMENTS_API_KEY: "synthetic-np-api-key-0001",
      NOWPAYMENTS_IPN_SECRET: "synthetic-np-ipn-secret-0001",
      NOWPAYMENTS_IPN_CALLBACK_URL: `http://localhost:4000${NOWPAYMENTS_IPN_PATH}`,
      NOWPAYMENTS_SUCCESS_URL: "http://localhost:3000/checkout/success",
      NOWPAYMENTS_CANCEL_URL: "http://localhost:3000/checkout/cancel",
    } satisfies RawEnvironment;
    expect(loadApiConfig(local).payment.nowpayments.baseUrl).toBe("http://127.0.0.1:9999");
    expect(loadApiConfig({ ...local, APP_ENV: "test", NODE_ENV: "test" }).payment.provider).toBe(
      "nowpayments",
    );
  });

  it("rejects the retired plisio provider and removed variables stay unread", () => {
    const error = failure({ ...DEPLOYED, PAYMENT_PROVIDER: "plisio" });
    expect(error.message).toBe("Invalid api configuration: PAYMENT_PROVIDER");
    expect(error.issueMessages.join(" ")).toMatch(/NOWPayments/);
    // Leftover PLISIO_* variables are ignored, never read.
    const config = loadApiConfig({ ...DEPLOYED, PLISIO_API_KEY: "leftover", PLISIO_BASE_URL: "x" });
    expect(JSON.stringify(config)).not.toContain("leftover");
  });

  it("refuses an unsupported mock-style provider value", () => {
    expect(fieldsOf({ ...DEPLOYED, PAYMENT_PROVIDER: "stripe" })).toBe("PAYMENT_PROVIDER");
    expect(failure({ ...DEPLOYED, PAYMENT_PROVIDER: "stripe" }).issueMessages.join(" ")).toContain(
      "mock or nowpayments",
    );
  });

  it("never prints secret values in configuration errors", () => {
    const error = failure({
      ...DEPLOYED,
      NOWPAYMENTS_API_KEY: "short",
      NOWPAYMENTS_IPN_CALLBACK_URL: "http://api.example.test/wrong",
    });
    expect(error.message).not.toContain("short");
    expect(error.issueMessages.join(" ")).not.toContain("short");
    expect(error.issueMessages.join(" ")).not.toContain("api.example.test");
  });

  it("exposes the signature profile list in the provider order", () => {
    expect([...NOWPAYMENTS_IPN_SIGNATURE_PROFILES]).toEqual([
      "SORTED_RECURSIVE_JS_NUMBERS",
      "SORTED_RECURSIVE_RAW_TOKENS",
      "SORTED_TOP_LEVEL_JS_NUMBERS",
    ]);
  });
});

describe("accepted coin allowlist parser", () => {
  it("treats unset and blank as an empty list", () => {
    expect(parseNowPaymentsPayCurrencies(undefined)).toEqual({ ok: true, value: [] });
    expect(parseNowPaymentsPayCurrencies("  ")).toEqual({ ok: true, value: [] });
  });

  it("parses the NP-R3 default template", () => {
    expect(
      parseNowPaymentsPayCurrencies("btc:BTC:BITCOIN_MAINNET,usdttrc20:USDT:TRON_TRC20"),
    ).toEqual({
      ok: true,
      value: [
        { code: "btc", asset: "BTC", network: "BITCOIN_MAINNET" },
        { code: "usdttrc20", asset: "USDT", network: "TRON_TRC20" },
      ],
    });
  });

  it("never expresses generic USDT: every entry carries a network", () => {
    expect(parseNowPaymentsPayCurrencies("usdt:USDT").ok).toBe(false);
    expect(parseNowPaymentsPayCurrencies("usdt:USDT:").ok).toBe(false);
  });
});
