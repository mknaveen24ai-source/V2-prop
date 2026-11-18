import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ConfigurationError } from "./environment.js";
import { loadApiConfig, loadEngineConfig, loadWorkerConfig } from "./server.js";
import { LOCAL_ONLY_SECRETS, hasDeploymentEntropy, isKnownPlaceholderSecret } from "./secrets.js";
import type { RawEnvironment } from "./raw-environment.js";

// S-01 / S-12: API, Engine and Worker refuse committed, missing, short or low-entropy
// secrets in every APP_ENV except local and test.
const fixtureKey = (label: string): string =>
  createHash("sha256").update(`prop-venturas-deployment-fixture:${label}`).digest("base64");

const DEPLOYED_ENVIRONMENT = {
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
  ENGINE_INSTANCE_ID: "engine-deployed-1",
  TRUSTED_PROXY_HOPS: "1",
  MARKET_DATA_PROVIDER: "biquote",
  // P-06: valid-format, unspendable placeholder firm wallets (zero/burn), never real ones.
  PAYOUT_FIRM_WALLET_BTC: "1111111111111111111114oLvT2",
  PAYOUT_FIRM_WALLET_TRON: "T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb",
  PAYOUT_FIRM_WALLET_ETHEREUM: "0x000000000000000000000000000000000000dEaD",
  PAYOUT_FIRM_WALLET_BSC: "0x000000000000000000000000000000000000dEaD",
  BIQUOTE_BASE_URL: "https://biquote.example.test",
  PAYMENT_PROVIDER: "nowpayments",
  NOWPAYMENTS_API_KEY: "fixture-nowpayments-api-key",
  NOWPAYMENTS_IPN_SECRET: "fixture-nowpayments-ipn-secret",
  NOWPAYMENTS_IPN_CALLBACK_URL: "https://api.example.test/api/v1/webhooks/payments/nowpayments",
  NOWPAYMENTS_SUCCESS_URL: "https://trader.example.test/checkout/success",
  NOWPAYMENTS_CANCEL_URL: "https://trader.example.test/checkout/cancel",
  AUTH_EMAIL_PROVIDER: "resend",
  AUTH_EMAIL_FROM: "security@example.test",
  RESEND_API_KEY: "re_fixture_only",
  AUTH_EMAIL_ENCRYPTION_KEY_BASE64: fixtureKey("AUTH_EMAIL_ENCRYPTION_KEY_BASE64"),
  TRADER_APP_ORIGIN: "https://trader.example.test",
  ADMIN_APP_ORIGIN: "https://admin.example.test",
  SUPPORT_APP_ORIGIN: "https://support.example.test",
  CORS_ALLOWED_ORIGINS:
    "https://trader.example.test,https://admin.example.test,https://support.example.test",
} satisfies RawEnvironment;

const LOADERS = {
  api: loadApiConfig,
  engine: loadEngineConfig,
  worker: loadWorkerConfig,
} as const;
type Service = keyof typeof LOADERS;
type Secret = keyof typeof LOCAL_ONLY_SECRETS;

const SERVICE_SECRETS: Readonly<Record<Service, readonly Secret[]>> = {
  api: [
    "TRADER_JWT_SECRET",
    "ADMIN_JWT_SECRET",
    "SUPPORT_JWT_SECRET",
    "ADMIN_TOTP_ENCRYPTION_KEY",
    "INTERNAL_SERVICE_AUTH_SECRET",
    "KYC_DATA_ENCRYPTION_KEY_BASE64",
    "PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64",
    "IDENTITY_LINKAGE_HMAC_KEY_BASE64",
    "DSAR_EXPORT_ENCRYPTION_KEY_BASE64",
  ],
  engine: ["TRADER_JWT_SECRET", "INTERNAL_SERVICE_AUTH_SECRET"],
  worker: ["INTERNAL_SERVICE_AUTH_SECRET"],
};

/** The issue path reported when a committed default reaches a deployed environment. */
function placeholderPath(service: Service, secret: Secret): string {
  if (secret === "INTERNAL_SERVICE_AUTH_SECRET") return "internalServices";
  if (secret.endsWith("_KEY_BASE64")) return secret;
  return service === "api" ? "authentication" : secret;
}

const textKey = encoded("staging-passphrase-typed-by-hand!");
const repeatingKey = Buffer.from(
  Array.from({ length: 32 }, (_, index) => 0xc0 + (index % 8)),
).toString("base64");
function encoded(value: string): string {
  return Buffer.from(value, "utf8").toString("base64");
}

const cases = (["staging", "production"] as const).flatMap((appEnv) =>
  (Object.keys(SERVICE_SECRETS) as Service[]).flatMap((service) =>
    SERVICE_SECRETS[service].flatMap((secret) =>
      (
        [
          ["missing", undefined, placeholderPath(service, secret)],
          [
            "the committed placeholder",
            LOCAL_ONLY_SECRETS[secret],
            placeholderPath(service, secret),
          ],
          ["31 bytes", randomBytes(31).toString("base64"), secret],
          ["base64 of typed text", textKey, secret],
          ["a repeating byte pattern", repeatingKey, secret],
        ] as const
      ).map(([problem, value, path]) => ({ appEnv, service, secret, problem, value, path })),
    ),
  ),
);

function environmentFor(appEnv: string, secret?: Secret, value?: string): RawEnvironment {
  const environment: Record<string, string> = { ...DEPLOYED_ENVIRONMENT, APP_ENV: appEnv };
  if (secret !== undefined) {
    if (value === undefined) delete environment[secret];
    else environment[secret] = value;
  }
  return environment;
}

describe("S-01 deployment secret refusal", () => {
  it.each(["staging", "production"] as const)(
    "boots every service in %s with independently generated keys",
    (appEnv) => {
      for (const load of Object.values(LOADERS)) {
        expect(load(environmentFor(appEnv)).appEnv).toBe(appEnv);
      }
    },
  );

  it.each(cases)(
    "$service refuses $secret as $problem in $appEnv",
    ({ appEnv, service, secret, value, path }) => {
      const load = LOADERS[service];
      expect(() => load(environmentFor(appEnv, secret, value))).toThrow(ConfigurationError);
      expect(() => load(environmentFor(appEnv, secret, value))).toThrow(path);
    },
  );

  it.each(["local", "test"] as const)(
    "keeps committed defaults usable for every service in %s",
    (appEnv) => {
      const environment = {
        APP_ENV: appEnv,
        NODE_ENV: appEnv === "test" ? "test" : "development",
        DATABASE_URL: "postgresql://propfirm_v2:local@localhost:5433/propfirm_v2",
        REDIS_URL: "redis://localhost:6380",
      } satisfies RawEnvironment;
      expect(loadApiConfig(environment).auth.trader.secret).toBe(
        LOCAL_ONLY_SECRETS.TRADER_JWT_SECRET,
      );
      expect(loadEngineConfig(environment).appEnv).toBe(appEnv);
      expect(loadWorkerConfig(environment).internal.authSecret).toBe(
        LOCAL_ONLY_SECRETS.INTERNAL_SERVICE_AUTH_SECRET,
      );
    },
  );

  it("audit probe: committed defaults REFUSE to boot every service in staging", () => {
    const staging = { ...DEPLOYED_ENVIRONMENT, APP_ENV: "staging" } as Record<string, string>;
    for (const secret of new Set(Object.values(SERVICE_SECRETS).flat())) delete staging[secret];
    const verdicts = Object.fromEntries(
      Object.entries(LOADERS).map(([service, load]) => {
        try {
          load(staging);
          return [service, "BOOTS"];
        } catch (error) {
          return [service, error instanceof ConfigurationError ? "REFUSES" : "CRASHES"];
        }
      }),
    );
    console.info(`S-01 probe (staging, committed defaults): ${JSON.stringify(verdicts)}`);
    expect(verdicts).toEqual({ api: "REFUSES", engine: "REFUSES", worker: "REFUSES" });
  });

  it("S-12: the Worker applies the API's internal-secret format rules in every environment", () => {
    for (const value of [
      "not-base64***",
      randomBytes(31).toString("base64"),
      encoded("a".repeat(32)),
    ]) {
      expect(() =>
        loadWorkerConfig({
          APP_ENV: "local",
          NODE_ENV: "development",
          DATABASE_URL: "postgresql://propfirm_v2:local@localhost:5433/propfirm_v2",
          REDIS_URL: "redis://localhost:6380",
          INTERNAL_SERVICE_AUTH_SECRET: value,
        }),
      ).toThrow("Invalid worker configuration: INTERNAL_SERVICE_AUTH_SECRET");
    }
  });

  it("S-02: validates KYC and payout keyrings and the KYC storage root at boot", () => {
    const staging = environmentFor("staging");
    const previousKyc = `k0:${fixtureKey("previous-kyc")}`;
    expect(
      loadApiConfig({
        ...staging,
        KYC_DATA_ENCRYPTION_KEY_ID: "k2",
        KYC_DATA_PREVIOUS_KEYS: previousKyc,
      }).dataProtection,
    ).toEqual({
      kyc: {
        keyring: {
          current: { id: "k2", keyBase64: DEPLOYED_ENVIRONMENT.KYC_DATA_ENCRYPTION_KEY_BASE64 },
          previous: [{ id: "k0", keyBase64: fixtureKey("previous-kyc") }],
        },
        storageRoot: DEPLOYED_ENVIRONMENT.KYC_PRIVATE_STORAGE_ROOT,
      },
      payoutDestination: {
        keyring: {
          current: {
            id: "k1",
            keyBase64: DEPLOYED_ENVIRONMENT.PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64,
          },
          previous: [],
        },
      },
      dsarExport: {
        keyring: {
          current: {
            id: "k1",
            keyBase64: DEPLOYED_ENVIRONMENT.DSAR_EXPORT_ENCRYPTION_KEY_BASE64,
          },
          previous: [],
        },
        storageRoot: DEPLOYED_ENVIRONMENT.DSAR_EXPORT_STORAGE_ROOT,
      },
      identityLinkage: { hmacKeyBase64: DEPLOYED_ENVIRONMENT.IDENTITY_LINKAGE_HMAC_KEY_BASE64 },
    });
    for (const [change, path] of [
      [{ KYC_PRIVATE_STORAGE_ROOT: undefined }, "KYC_PRIVATE_STORAGE_ROOT"],
      [{ KYC_PRIVATE_STORAGE_ROOT: ".local/private/kyc" }, "KYC_PRIVATE_STORAGE_ROOT"],
      [
        { KYC_DATA_ENCRYPTION_KEY_BASE64: randomBytes(33).toString("base64") },
        "KYC_DATA_ENCRYPTION_KEY_BASE64",
      ],
      [{ KYC_DATA_ENCRYPTION_KEY_ID: "bad id:1" }, "KYC_DATA_ENCRYPTION_KEY_ID"],
      [{ KYC_DATA_PREVIOUS_KEYS: "no-separator" }, "KYC_DATA_PREVIOUS_KEYS"],
      [
        { KYC_DATA_PREVIOUS_KEYS: `k0:${LOCAL_ONLY_SECRETS.KYC_DATA_ENCRYPTION_KEY_BASE64}` },
        "KYC_DATA_PREVIOUS_KEYS",
      ],
      [{ KYC_DATA_PREVIOUS_KEYS: `k1:${fixtureKey("previous-kyc")}` }, "KYC_DATA_PREVIOUS_KEYS"],
      [
        {
          PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64:
            DEPLOYED_ENVIRONMENT.KYC_DATA_ENCRYPTION_KEY_BASE64,
        },
        "PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64",
      ],
      // F-01: the blind-index HMAC key is never an encryption key and is always 32 strong bytes.
      [
        { IDENTITY_LINKAGE_HMAC_KEY_BASE64: DEPLOYED_ENVIRONMENT.KYC_DATA_ENCRYPTION_KEY_BASE64 },
        "IDENTITY_LINKAGE_HMAC_KEY_BASE64",
      ],
      [
        {
          IDENTITY_LINKAGE_HMAC_KEY_BASE64:
            DEPLOYED_ENVIRONMENT.PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64,
        },
        "IDENTITY_LINKAGE_HMAC_KEY_BASE64",
      ],
      [
        { IDENTITY_LINKAGE_HMAC_KEY_BASE64: randomBytes(33).toString("base64") },
        "IDENTITY_LINKAGE_HMAC_KEY_BASE64",
      ],
      [{ IDENTITY_LINKAGE_HMAC_KEY_BASE64: "not-base64***" }, "IDENTITY_LINKAGE_HMAC_KEY_BASE64"],
      [
        {
          IDENTITY_LINKAGE_HMAC_KEY_BASE64: DEPLOYED_ENVIRONMENT.DSAR_EXPORT_ENCRYPTION_KEY_BASE64,
        },
        "IDENTITY_LINKAGE_HMAC_KEY_BASE64",
      ],
      // L-02 (D-46): DSAR exports have their own key (never the KYC or payout key), a real
      // 32-byte value outside local/test, and an explicit absolute storage root.
      [
        { DSAR_EXPORT_ENCRYPTION_KEY_BASE64: DEPLOYED_ENVIRONMENT.KYC_DATA_ENCRYPTION_KEY_BASE64 },
        "DSAR_EXPORT_ENCRYPTION_KEY_BASE64",
      ],
      [
        {
          DSAR_EXPORT_ENCRYPTION_KEY_BASE64:
            DEPLOYED_ENVIRONMENT.PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64,
        },
        "DSAR_EXPORT_ENCRYPTION_KEY_BASE64",
      ],
      [
        { DSAR_EXPORT_ENCRYPTION_KEY_BASE64: LOCAL_ONLY_SECRETS.DSAR_EXPORT_ENCRYPTION_KEY_BASE64 },
        "DSAR_EXPORT_ENCRYPTION_KEY_BASE64",
      ],
      [
        { DSAR_EXPORT_ENCRYPTION_KEY_BASE64: randomBytes(33).toString("base64") },
        "DSAR_EXPORT_ENCRYPTION_KEY_BASE64",
      ],
      [{ DSAR_EXPORT_ENCRYPTION_KEY_ID: "bad id:1" }, "DSAR_EXPORT_ENCRYPTION_KEY_ID"],
      [{ DSAR_EXPORT_PREVIOUS_KEYS: "no-separator" }, "DSAR_EXPORT_PREVIOUS_KEYS"],
      [{ DSAR_EXPORT_STORAGE_ROOT: undefined }, "DSAR_EXPORT_STORAGE_ROOT"],
      [{ DSAR_EXPORT_STORAGE_ROOT: ".local/private/exports" }, "DSAR_EXPORT_STORAGE_ROOT"],
    ] as const) {
      const environment: Record<string, string | undefined> = { ...staging, ...change };
      for (const [key, value] of Object.entries(environment))
        if (value === undefined) delete environment[key];
      expect(() => loadApiConfig(environment as RawEnvironment), path).toThrow(path);
    }
    // Local keeps the historical fallback for an unset or relative root.
    expect(
      loadApiConfig({
        APP_ENV: "local",
        NODE_ENV: "development",
        DATABASE_URL: "postgresql://propfirm_v2:local@localhost:5433/propfirm_v2",
        REDIS_URL: "redis://localhost:6380",
        KYC_PRIVATE_STORAGE_ROOT: ".local/private/kyc",
      }).dataProtection.kyc.storageRoot,
    ).toBe("/tmp/prop-venturas-private-kyc");
    expect(
      loadApiConfig({
        APP_ENV: "local",
        NODE_ENV: "development",
        DATABASE_URL: "postgresql://propfirm_v2:local@localhost:5433/propfirm_v2",
        REDIS_URL: "redis://localhost:6380",
        DSAR_EXPORT_STORAGE_ROOT: ".local/private/exports",
      }).dataProtection.dsarExport.storageRoot,
    ).toBe("/tmp/prop-venturas-dsar-exports");
  });

  it("S-15: validates the admin TOTP keyring at boot and keeps it apart from data keys", () => {
    const staging = environmentFor("staging");
    const oldTotp = fixtureKey("previous-admin-totp");
    expect(
      loadApiConfig({
        ...staging,
        ADMIN_TOTP_ENCRYPTION_KEY_ID: "k2",
        ADMIN_TOTP_PREVIOUS_KEYS: `k1:${oldTotp}`,
      }).auth.admin.totpKeyring,
    ).toEqual({
      current: { id: "k2", keyBase64: DEPLOYED_ENVIRONMENT.ADMIN_TOTP_ENCRYPTION_KEY },
      previous: [{ id: "k1", keyBase64: oldTotp }],
    });
    expect(loadApiConfig(staging).auth.admin.totpKeyring).toEqual({
      current: { id: "k1", keyBase64: DEPLOYED_ENVIRONMENT.ADMIN_TOTP_ENCRYPTION_KEY },
      previous: [],
    });
    const failingFields = (change: Readonly<Record<string, string>>): readonly string[] => {
      try {
        loadApiConfig({ ...staging, ...change });
      } catch (error) {
        expect(error).toBeInstanceOf(ConfigurationError);
        return (error as Error).message.replace(/^Invalid api configuration: /, "").split(", ");
      }
      return [];
    };
    for (const [change, path] of [
      [{ ADMIN_TOTP_ENCRYPTION_KEY_ID: "bad id:1" }, "ADMIN_TOTP_ENCRYPTION_KEY_ID"],
      [{ ADMIN_TOTP_PREVIOUS_KEYS: "no-separator" }, "ADMIN_TOTP_PREVIOUS_KEYS"],
      [{ ADMIN_TOTP_PREVIOUS_KEYS: "bad id:" + oldTotp }, "ADMIN_TOTP_PREVIOUS_KEYS"],
      [
        { ADMIN_TOTP_PREVIOUS_KEYS: `k0:${Buffer.alloc(32).toString("base64")}` },
        "ADMIN_TOTP_PREVIOUS_KEYS",
      ],
      [
        { ADMIN_TOTP_PREVIOUS_KEYS: `k0:${randomBytes(31).toString("base64")}` },
        "ADMIN_TOTP_PREVIOUS_KEYS",
      ],
      [
        { ADMIN_TOTP_PREVIOUS_KEYS: `k0:${LOCAL_ONLY_SECRETS.ADMIN_TOTP_ENCRYPTION_KEY}` },
        "ADMIN_TOTP_PREVIOUS_KEYS",
      ],
      // A duplicate id, then duplicate key material, inside the TOTP ring.
      [{ ADMIN_TOTP_PREVIOUS_KEYS: `k1:${oldTotp}` }, "ADMIN_TOTP_PREVIOUS_KEYS"],
      [
        { ADMIN_TOTP_PREVIOUS_KEYS: `k0:${DEPLOYED_ENVIRONMENT.ADMIN_TOTP_ENCRYPTION_KEY}` },
        "ADMIN_TOTP_PREVIOUS_KEYS",
      ],
      // Domain separation: no TOTP key may be a KYC, payout, DSAR or identity-linkage key.
      [
        { ADMIN_TOTP_ENCRYPTION_KEY: DEPLOYED_ENVIRONMENT.KYC_DATA_ENCRYPTION_KEY_BASE64 },
        "ADMIN_TOTP_ENCRYPTION_KEY",
      ],
      [
        {
          ADMIN_TOTP_ENCRYPTION_KEY: DEPLOYED_ENVIRONMENT.PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64,
        },
        "ADMIN_TOTP_ENCRYPTION_KEY",
      ],
      [
        { ADMIN_TOTP_ENCRYPTION_KEY: DEPLOYED_ENVIRONMENT.DSAR_EXPORT_ENCRYPTION_KEY_BASE64 },
        "ADMIN_TOTP_ENCRYPTION_KEY",
      ],
      [
        { ADMIN_TOTP_ENCRYPTION_KEY: DEPLOYED_ENVIRONMENT.IDENTITY_LINKAGE_HMAC_KEY_BASE64 },
        "ADMIN_TOTP_ENCRYPTION_KEY",
      ],
      [
        { ADMIN_TOTP_PREVIOUS_KEYS: `k0:${DEPLOYED_ENVIRONMENT.KYC_DATA_ENCRYPTION_KEY_BASE64}` },
        "ADMIN_TOTP_PREVIOUS_KEYS",
      ],
    ] as const) {
      expect(failingFields(change), JSON.stringify(Object.keys(change))).toEqual([path]);
    }
    // Local and test keep their committed defaults and accept a well-formed ring.
    expect(
      loadApiConfig({
        APP_ENV: "test",
        NODE_ENV: "test",
        DATABASE_URL: "postgresql://propfirm_v2:local@localhost:5433/propfirm_v2",
        REDIS_URL: "redis://localhost:6380",
        ADMIN_TOTP_PREVIOUS_KEYS: `k0:${oldTotp}`,
      }).auth.admin.totpKeyring.previous,
    ).toEqual([{ id: "k0", keyBase64: oldTotp }]);
  });

  it("S-03: deployments name a real payment provider; mock secrets stay private", () => {
    const staging = environmentFor("staging");
    const { PAYMENT_PROVIDER: _named, ...unnamed } = staging as Record<string, string>;
    void _named;
    for (const environment of [
      unnamed,
      { ...staging, PAYMENT_PROVIDER: "mock" },
      environmentFor("production", undefined, undefined),
    ].map((environment, index) =>
      index === 2 ? { ...environment, PAYMENT_PROVIDER: "mock" } : environment,
    )) {
      expect(() => loadApiConfig(environment)).toThrow("PAYMENT_PROVIDER");
    }
    // The retired provider is refused in every deployed environment, with an explicit message.
    for (const appEnv of ["staging", "production"]) {
      try {
        loadApiConfig({ ...environmentFor(appEnv), PAYMENT_PROVIDER: "plisio" });
        expect.unreachable("plisio must be refused");
      } catch (error) {
        expect(error).toBeInstanceOf(ConfigurationError);
        expect((error as ConfigurationError).issueMessages.join(" ")).toContain("NOWPayments");
      }
    }
    expect(() =>
      loadApiConfig({ ...staging, MOCK_PAYMENT_CALLBACK_SECRET: "x".repeat(40) }),
    ).toThrow("MOCK_PAYMENT_CALLBACK_SECRET");
    const test = {
      APP_ENV: "test",
      NODE_ENV: "test",
      DATABASE_URL: "postgresql://propfirm_v2:local@localhost:5433/propfirm_v2",
      REDIS_URL: "redis://localhost:6380",
    } satisfies RawEnvironment;
    expect(loadApiConfig(test).payment).toMatchObject({
      provider: "mock",
      mockCallbackSecret: null,
    });
    for (const secret of ["mock-plisio-secret", "short-secret"]) {
      expect(() => loadApiConfig({ ...test, MOCK_PAYMENT_CALLBACK_SECRET: secret })).toThrow(
        "MOCK_PAYMENT_CALLBACK_SECRET",
      );
    }
    const harness = randomBytes(32).toString("base64url");
    expect(
      loadApiConfig({ ...test, MOCK_PAYMENT_CALLBACK_SECRET: harness }).payment.mockCallbackSecret,
    ).toBe(harness);
  });

  it("lists every committed local template key as a placeholder", () => {
    const example = readFileSync(
      new URL("../../../.env.development.example", import.meta.url),
      "utf8",
    );
    const committed = [...example.matchAll(/^([A-Z0-9_]+(?:SECRET|KEY_BASE64|_KEY))=(\S+)$/gm)];
    expect(committed.length).toBeGreaterThan(0);
    for (const [, name, value] of committed) {
      expect(isKnownPlaceholderSecret(value!), name).toBe(true);
    }
  });

  it("estimates entropy conservatively", () => {
    expect(hasDeploymentEntropy(randomBytes(32))).toBe(true);
    expect(hasDeploymentEntropy(Buffer.from(textKey, "base64"))).toBe(false);
    // Long random printable material (e.g. a 40-character generated password) still qualifies.
    expect(hasDeploymentEntropy(Buffer.from(randomBytes(30).toString("base64url")))).toBe(true);
    expect(hasDeploymentEntropy(Buffer.from(repeatingKey, "base64"))).toBe(false);
  });
});
