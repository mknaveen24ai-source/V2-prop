// DV-01 local rehearsal: fill every `# REQUIRED` value of a copied .env.example with generated
// test secrets and local rehearsal hosts, then append the rehearsal-only overlay (disposable
// local-db PostgreSQL, high host ports). Never use the output for a real deployment.
//   node deploy/rehearsal/fill-env.mjs <.env copied from .env.example> [https port]
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const [envPath, httpsPortArgument = "18443"] = process.argv.slice(2);
if (!envPath) throw new Error("usage: fill-env.mjs <.env> [https port]");
const httpsPort = Number(httpsPortArgument);
if (!Number.isInteger(httpsPort) || httpsPort < 1024) throw new Error("Invalid https port");

const key = () => randomBytes(32).toString("base64");
const hex = () => randomBytes(32).toString("hex");
const hosts = {
  trader: "trader.propventuras.localhost",
  admin: "admin.propventuras.localhost",
  support: "support.propventuras.localhost",
  marketing: "propventuras.localhost",
};
const origin = (host) => `https://${host}:${httpsPort}`;
const postgresPassword = hex();

// Rehearsal values for each REQUIRED key; prefilled non-secret values are kept unless listed.
const rehearsal = {
  APP_ENV: "staging",
  TRADER_HOST: hosts.trader,
  ADMIN_HOST: hosts.admin,
  SUPPORT_HOST: hosts.support,
  MARKETING_HOST: hosts.marketing,
  TRADER_APP_ORIGIN: origin(hosts.trader),
  ADMIN_APP_ORIGIN: origin(hosts.admin),
  SUPPORT_APP_ORIGIN: origin(hosts.support),
  CORS_ALLOWED_ORIGINS: [hosts.trader, hosts.admin, hosts.support].map(origin).join(","),
  DATABASE_URL: `postgresql://prop_venturas:${postgresPassword}@postgres:5432/prop_venturas`,
  REDIS_PASSWORD: hex(),
  TRADER_JWT_SECRET: key(),
  ADMIN_JWT_SECRET: key(),
  SUPPORT_JWT_SECRET: key(),
  ADMIN_TOTP_ENCRYPTION_KEY: key(),
  INTERNAL_SERVICE_AUTH_SECRET: key(),
  AUTH_EMAIL_FROM: "security@propventuras.localhost",
  // Never called during the rehearsal: no account email is queued on an empty database.
  RESEND_API_KEY: `re_rehearsal_${hex()}`,
  AUTH_EMAIL_ENCRYPTION_KEY_BASE64: key(),
  // Never called during the rehearsal: NOWPAYMENTS_CREATE_ENABLED stays false, no checkout is created.
  NOWPAYMENTS_API_KEY: `rehearsal-api-${hex()}`,
  NOWPAYMENTS_IPN_SECRET: `rehearsal-ipn-${hex()}`,
  NOWPAYMENTS_IPN_CALLBACK_URL: `${origin(hosts.trader)}/api/v1/webhooks/payments/nowpayments`,
  NOWPAYMENTS_SUCCESS_URL: `${origin(hosts.trader)}/checkout/success`,
  NOWPAYMENTS_CANCEL_URL: `${origin(hosts.trader)}/checkout/cancel`,
  KYC_DATA_ENCRYPTION_KEY_BASE64: key(),
  PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64: key(),
  IDENTITY_LINKAGE_HMAC_KEY_BASE64: key(),
  DSAR_EXPORT_ENCRYPTION_KEY_BASE64: key(),
  // P-06: valid-format, unspendable placeholder wallets (zero/burn addresses); no payout is made.
  PAYOUT_FIRM_WALLET_BTC: "1111111111111111111114oLvT2",
  PAYOUT_FIRM_WALLET_TRON: "T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb",
  PAYOUT_FIRM_WALLET_ETHEREUM: "0x000000000000000000000000000000000000dEaD",
  PAYOUT_FIRM_WALLET_BSC: "0x000000000000000000000000000000000000dEaD",
  ENGINE_INSTANCE_ID: "engine-rehearsal",
  BROKER_TIME_ZONE: "UTC",
  // Staging allows the deterministic mock feed; the rehearsal makes no outbound calls.
  MARKET_DATA_PROVIDER: "mock",
};

// Each variable follows a comment block that starts with its `# REQUIRED` / `# OPTIONAL` marker.
const lines = readFileSync(envPath, "utf8").split("\n");
const filled = [];
let marker = "";
for (let index = 0; index < lines.length; index += 1) {
  const line = lines[index];
  const active = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
  if (!active) {
    if (/^# [A-Z][A-Z0-9_]*=/.test(line) || !line.startsWith("#")) marker = "";
    else if (/^# (REQUIRED|OPTIONAL)\b/.test(line)) marker = line;
    continue;
  }
  const required = marker.startsWith("# REQUIRED");
  marker = "";
  if (!required) continue;
  const [, name, value] = active;
  if (name in rehearsal) {
    lines[index] = `${name}=${rehearsal[name]}`;
    filled.push(name);
  } else if (value === "") {
    throw new Error(`No rehearsal value for REQUIRED ${name}`);
  }
}
const missing = Object.keys(rehearsal).filter((name) => !filled.includes(name));
if (missing.length > 0) throw new Error(`Not REQUIRED in the template: ${missing.join(", ")}`);

lines.push(
  "# --- Local rehearsal overlay (deploy/rehearsal/fill-env.mjs) ---",
  "COMPOSE_PROFILES=local-db",
  `POSTGRES_PASSWORD=${postgresPassword}`,
  "EDGE_HTTP_PORT=18480",
  `EDGE_HTTPS_PORT=${httpsPort}`,
  "",
);
writeFileSync(envPath, lines.join("\n"), { mode: 0o600 });
console.log(`Filled ${filled.length} REQUIRED values: ${filled.join(", ")}`);
