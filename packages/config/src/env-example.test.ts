import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ConfigurationError } from "./environment.js";
import {
  SERVICE_ENVIRONMENT_KEYS,
  loadApiConfig,
  loadEngineConfig,
  loadWorkerConfig,
} from "./server.js";
import type { RawEnvironment } from "./raw-environment.js";

// L-06: .env.example is the complete deployment template for docker-compose.prod.yml. It lists
// every variable the services read, each marked REQUIRED or OPTIONAL (default: …), and holds no
// usable secret: an operator who copies it and fills only the REQUIRED values gets a stack that
// boots, and one who leaves a secret unfilled gets a stack that refuses to.
const read = (path: string): string =>
  readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");

interface TemplateEntry {
  readonly name: string;
  readonly value: string;
  readonly active: boolean;
  readonly marker: string;
}

function parseTemplate(text: string): TemplateEntry[] {
  const entries: TemplateEntry[] = [];
  let marker = "";
  for (const line of text.split("\n")) {
    const variable = /^(# )?([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (variable) {
      entries.push({
        name: variable[2]!,
        value: variable[3]!,
        active: variable[1] === undefined,
        marker,
      });
      marker = "";
    } else if (!line.startsWith("#")) marker = "";
    else if (/^# (REQUIRED|OPTIONAL)\b/.test(line)) marker = line;
  }
  return entries;
}

const template = parseTemplate(read(".env.example"));
const compose = read("docker-compose.prod.yml");
const composeVariables = new Set(
  [...compose.matchAll(/\$\{([A-Z][A-Z0-9_]*)/g)].map((match) => match[1]!),
);
const schemaKeys = new Set(Object.values(SERVICE_ENVIRONMENT_KEYS).flat());
const SECRETS = [
  "TRADER_JWT_SECRET",
  "ADMIN_JWT_SECRET",
  "SUPPORT_JWT_SECRET",
  "ADMIN_TOTP_ENCRYPTION_KEY",
  "INTERNAL_SERVICE_AUTH_SECRET",
  "AUTH_EMAIL_ENCRYPTION_KEY_BASE64",
  "KYC_DATA_ENCRYPTION_KEY_BASE64",
  "PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64",
  "IDENTITY_LINKAGE_HMAC_KEY_BASE64",
  "DSAR_EXPORT_ENCRYPTION_KEY_BASE64",
] as const;
// docker-compose.prod.yml sets these for the services from its own topology.
const COMPOSE_SET = {
  NODE_ENV: "production",
  REDIS_URL: "redis://:rehearsal@redis:6379/0",
  API_INTERNAL_URL: "http://api:4000/api/v1",
  ENGINE_INTERNAL_URL: "http://engine:4100",
  KYC_PRIVATE_STORAGE_ROOT: "/var/lib/prop-venturas/kyc",
  DSAR_EXPORT_STORAGE_ROOT: "/var/lib/prop-venturas/exports",
} as const;
// What an operator fills in: every REQUIRED value that the template leaves empty.
const OPERATOR_VALUES: Readonly<Record<string, string>> = {
  TRADER_HOST: "app.example.com",
  ADMIN_HOST: "admin.example.com",
  SUPPORT_HOST: "support.example.com",
  MARKETING_HOST: "example.com",
  TRADER_APP_ORIGIN: "https://app.example.com",
  ADMIN_APP_ORIGIN: "https://admin.example.com",
  SUPPORT_APP_ORIGIN: "https://support.example.com",
  CORS_ALLOWED_ORIGINS:
    "https://app.example.com,https://admin.example.com,https://support.example.com",
  DATABASE_URL:
    "postgresql://propventuras:fixture@db.example.com:5432/propventuras?sslmode=verify-full",
  REDIS_PASSWORD: "fixture",
  AUTH_EMAIL_FROM: "security@example.com",
  RESEND_API_KEY: "re_fixture",
  NOWPAYMENTS_API_KEY: "fixture-nowpayments-api-key",
  NOWPAYMENTS_IPN_SECRET: "fixture-nowpayments-ipn-secret",
  NOWPAYMENTS_IPN_CALLBACK_URL: "https://app.example.com/api/v1/webhooks/payments/nowpayments",
  NOWPAYMENTS_SUCCESS_URL: "https://app.example.com/checkout/success",
  NOWPAYMENTS_CANCEL_URL: "https://app.example.com/checkout/cancel",
  ENGINE_INSTANCE_ID: "engine-1",
  BROKER_TIME_ZONE: "UTC",
  // P-06: valid-format, unspendable placeholder firm wallets (zero/burn), never real ones.
  PAYOUT_FIRM_WALLET_BTC: "1111111111111111111114oLvT2",
  PAYOUT_FIRM_WALLET_TRON: "T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb",
  PAYOUT_FIRM_WALLET_ETHEREUM: "0x000000000000000000000000000000000000dEaD",
  PAYOUT_FIRM_WALLET_BSC: "0x000000000000000000000000000000000000dEaD",
};

/** The services' environment under compose: active template lines plus the compose overrides. */
function deployedEnvironment(appEnv: string, filled: Readonly<Record<string, string>>) {
  const environment: Record<string, string> = {};
  for (const entry of template) if (entry.active) environment[entry.name] = entry.value;
  return { ...environment, ...filled, ...COMPOSE_SET, APP_ENV: appEnv } as RawEnvironment;
}

function failingFields(load: () => unknown): string[] {
  try {
    load();
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigurationError);
    return (error as Error).message.replace(/^Invalid \w+ configuration: /, "").split(", ");
  }
  return [];
}

describe(".env.example deployment template (L-06)", () => {
  it("lists every variable the API, Engine and Worker config schemas read", () => {
    const listed = new Set(template.map((entry) => entry.name));
    expect([...schemaKeys].filter((key) => !listed.has(key))).toEqual([]);
  });

  it("S-15: lists the admin TOTP key id and previous keys as commented OPTIONAL entries", () => {
    for (const name of ["ADMIN_TOTP_ENCRYPTION_KEY_ID", "ADMIN_TOTP_PREVIOUS_KEYS"]) {
      const entry = template.find((candidate) => candidate.name === name);
      expect(entry, name).toMatchObject({ active: false });
      expect(entry?.marker, name).toMatch(/^# OPTIONAL \(default: /);
      expect(schemaKeys.has(name), name).toBe(true);
    }
  });

  it("lists every variable docker-compose.prod.yml interpolates", () => {
    const listed = new Set(template.map((entry) => entry.name));
    expect([...composeVariables].filter((key) => !listed.has(key))).toEqual([]);
  });

  it("lists nothing that no service or compose file reads", () => {
    expect(
      template
        .map((entry) => entry.name)
        .filter((name) => !schemaKeys.has(name) && !composeVariables.has(name)),
    ).toEqual([]);
  });

  it("lists each variable once, after a REQUIRED or OPTIONAL (default: …) marker and meaning", () => {
    const names = template.map((entry) => entry.name);
    expect(names.filter((name, index) => names.indexOf(name) !== index)).toEqual([]);
    for (const entry of template) {
      expect(entry.marker, entry.name).toMatch(/^# (REQUIRED|OPTIONAL \(default: [^)]+\))(:| in)/);
      expect(entry.marker.replace(/^# [^:]*:/, "").trim().length, entry.name).toBeGreaterThan(5);
    }
  });

  it("marks every value the operator must fill in as REQUIRED, payout firm wallets included (P-06)", () => {
    for (const name of Object.keys(OPERATOR_VALUES)) {
      const entry = template.find((candidate) => candidate.name === name);
      expect(entry, name).toMatchObject({ active: true, value: "" });
      expect(entry?.marker, name).toMatch(/^# REQUIRED/);
    }
  });

  it("keeps REQUIRED entries active and OPTIONAL entries commented out", () => {
    for (const entry of template) {
      expect(entry.active, entry.name).toBe(entry.marker.startsWith("# REQUIRED"));
    }
  });

  it("leaves every secret and credential empty", () => {
    for (const name of [
      ...SECRETS,
      "RESEND_API_KEY",
      "NOWPAYMENTS_API_KEY",
      "NOWPAYMENTS_IPN_SECRET",
      "REDIS_PASSWORD",
    ]) {
      const entry = template.find((candidate) => candidate.name === name);
      expect(entry, name).toMatchObject({ active: true, value: "" });
    }
    expect(template.find((entry) => entry.name === "DATABASE_URL")?.value).toBe("");
    expect(template.find((entry) => entry.name === "MOCK_PAYMENT_CALLBACK_SECRET")?.active).toBe(
      false,
    );
  });

  it("ships NOWPayments with creation off, the NP-R3 coin template and no pinned signature profile", () => {
    const entry = (name: string) => template.find((candidate) => candidate.name === name);
    expect(entry("PAYMENT_PROVIDER")).toMatchObject({ active: true, value: "nowpayments" });
    expect(entry("NOWPAYMENTS_CREATE_ENABLED")).toMatchObject({ active: false, value: "false" });
    expect(entry("NOWPAYMENTS_PAY_CURRENCIES")).toMatchObject({
      active: false,
      value: "btc:BTC:BITCOIN_MAINNET,usdttrc20:USDT:TRON_TRC20",
    });
    expect(entry("NOWPAYMENTS_IPN_SIGNATURE_PROFILE")?.active).toBe(false);
    for (const name of ["NOWPAYMENTS_AUTH_EMAIL", "NOWPAYMENTS_AUTH_PASSWORD"]) {
      expect(entry(name), name).toMatchObject({ active: false });
    }
    expect(template.some((candidate) => candidate.name.startsWith("PLISIO_"))).toBe(false);
  });

  it.each(["staging", "production"])(
    "refuses to boot %s with the template's unfilled secrets (S-01/S-02)",
    (appEnv) => {
      const environment = deployedEnvironment(appEnv, OPERATOR_VALUES);
      const api = failingFields(() => loadApiConfig(environment));
      expect(api).toEqual(expect.arrayContaining([...SECRETS]));
      expect(failingFields(() => loadEngineConfig(environment))).toEqual(
        expect.arrayContaining(["TRADER_JWT_SECRET", "INTERNAL_SERVICE_AUTH_SECRET"]),
      );
      expect(failingFields(() => loadWorkerConfig(environment))).toEqual(
        expect.arrayContaining([
          "INTERNAL_SERVICE_AUTH_SECRET",
          "AUTH_EMAIL_ENCRYPTION_KEY_BASE64",
        ]),
      );
    },
  );

  it.each(["staging", "production"])(
    "boots %s once only the REQUIRED values are filled in",
    (appEnv) => {
      const secrets = Object.fromEntries(
        SECRETS.map((name) => [name, randomBytes(32).toString("base64")]),
      );
      const environment = deployedEnvironment(appEnv, { ...OPERATOR_VALUES, ...secrets });
      const required = template.filter((entry) => entry.active).map((entry) => entry.name);
      expect(required.filter((name) => environment[name] === "")).toEqual([]);
      expect(loadApiConfig(environment).trustedProxyHops).toBe(1);
      expect(loadEngineConfig(environment).marketData.provider).toBe("biquote");
      expect(loadWorkerConfig(environment).authEmail.provider).toBe("resend");
    },
  );

  it("matches the values docker-compose.prod.yml fixes for the services", () => {
    for (const [name, value] of Object.entries(COMPOSE_SET)) {
      if (name === "REDIS_URL") expect(compose).toContain("@redis:6379/0");
      else expect(compose).toContain(`${name}: ${value}`);
    }
  });
});
