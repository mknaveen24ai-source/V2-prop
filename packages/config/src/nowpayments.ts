import type { z } from "zod";
import { PUBLIC_MOCK_CALLBACK_SECRET, allowsLocalSecrets } from "./secrets.js";
import type { AppEnvironment } from "./environment.js";

/** Production API host. Production must use exactly this origin (no path). */
export const NOWPAYMENTS_PRODUCTION_API_URL = "https://api.nowpayments.io";
/** Sandbox host. Allowed in staging and local/test only; never in production. */
export const NOWPAYMENTS_SANDBOX_API_URL = "https://api-sandbox.nowpayments.io";
/** Fixed Prop Venturas IPN route; the configured callback URL must end with it. */
export const NOWPAYMENTS_IPN_PATH = "/api/v1/webhooks/payments/nowpayments";

/**
 * Candidate IPN canonicalizations (same list and order as `@propfirm/providers`, which config
 * cannot import). Unset verifies all of them; a pinned value verifies only that one.
 */
export const NOWPAYMENTS_IPN_SIGNATURE_PROFILES = [
  "SORTED_RECURSIVE_JS_NUMBERS",
  "SORTED_RECURSIVE_RAW_TOKENS",
  "SORTED_TOP_LEVEL_JS_NUMBERS",
] as const;
export type NowPaymentsIpnSignatureProfile = (typeof NOWPAYMENTS_IPN_SIGNATURE_PROFILES)[number];

/** Local asset/network pairs an accepted provider coin may map to (mirrors the payment enums). */
export const NOWPAYMENTS_ASSET_NETWORKS = Object.freeze({
  BTC: Object.freeze(["BITCOIN_MAINNET"] as const),
  USDT: Object.freeze(["TRON_TRC20", "POLYGON_POS", "BSC_BEP20"] as const),
});
export type NowPaymentsAsset = keyof typeof NOWPAYMENTS_ASSET_NETWORKS;
export type NowPaymentsNetwork = (typeof NOWPAYMENTS_ASSET_NETWORKS)[NowPaymentsAsset][number];

export interface NowPaymentsPayCurrency {
  /** Exact lower-case provider coin code, for example `usdttrc20`. */
  readonly code: string;
  readonly asset: NowPaymentsAsset;
  readonly network: NowPaymentsNetwork;
}

export type PayCurrencyParseResult =
  | { readonly ok: true; readonly value: readonly NowPaymentsPayCurrency[] }
  | { readonly ok: false; readonly message: string };

const COIN_CODE = /^[a-z0-9]{2,32}$/;

/**
 * Parses `code:ASSET:NETWORK,...`. Unset or blank is an empty list (creation refused, fail
 * closed). Codes are lower-case exact strings, unique; pairs must be a supported asset/network
 * and unique. Generic USDT is not expressible: every entry names its network.
 */
export function parseNowPaymentsPayCurrencies(raw: string | undefined): PayCurrencyParseResult {
  if (raw === undefined || raw.trim() === "") return { ok: true, value: [] };
  const entries: NowPaymentsPayCurrency[] = [];
  for (const part of raw.split(",")) {
    const fields = part.trim().split(":");
    const [code, asset, network] = fields;
    if (fields.length !== 3 || code === undefined || asset === undefined || network === undefined) {
      return { ok: false, message: "Each entry must be code:ASSET:NETWORK" };
    }
    if (!COIN_CODE.test(code)) {
      return { ok: false, message: "Coin codes must be lower-case letters and digits" };
    }
    if (!Object.hasOwn(NOWPAYMENTS_ASSET_NETWORKS, asset)) {
      return { ok: false, message: "Unsupported asset (use BTC or USDT)" };
    }
    const allowed: readonly string[] = NOWPAYMENTS_ASSET_NETWORKS[asset as NowPaymentsAsset];
    if (!allowed.includes(network)) {
      return { ok: false, message: `Unsupported network ${network} for ${asset}` };
    }
    entries.push({
      code,
      asset: asset as NowPaymentsAsset,
      network: network as NowPaymentsNetwork,
    });
  }
  const codes = new Set(entries.map((entry) => entry.code));
  const pairs = new Set(entries.map((entry) => `${entry.asset}:${entry.network}`));
  if (codes.size !== entries.length || pairs.size !== entries.length) {
    return { ok: false, message: "Coin codes and asset/network pairs must be unique" };
  }
  return { ok: true, value: Object.freeze(entries) };
}

/** The fields the cross-field rules read. */
export interface NowPaymentsEnvironment {
  readonly APP_ENV: AppEnvironment;
  readonly PAYMENT_PROVIDER?: "mock" | "nowpayments" | undefined;
  readonly NOWPAYMENTS_API_BASE_URL: string;
  readonly NOWPAYMENTS_API_KEY?: string | undefined;
  readonly NOWPAYMENTS_IPN_SECRET?: string | undefined;
  readonly NOWPAYMENTS_AUTH_EMAIL?: string | undefined;
  readonly NOWPAYMENTS_AUTH_PASSWORD?: string | undefined;
  readonly NOWPAYMENTS_IPN_CALLBACK_URL?: string | undefined;
  readonly NOWPAYMENTS_SUCCESS_URL?: string | undefined;
  readonly NOWPAYMENTS_CANCEL_URL?: string | undefined;
  readonly NOWPAYMENTS_PARTIALLY_PAID_URL?: string | undefined;
  readonly NOWPAYMENTS_CREATE_ENABLED: "true" | "false";
  readonly NOWPAYMENTS_PAY_CURRENCIES?: string | undefined;
}

const LOOPBACK_HOST = /^(?:localhost|127\.\d+\.\d+\.\d+|\[::1\]|0\.0\.0\.0)$/i;

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

/** Cross-field NOWPayments rules (NP-A12). Messages never include values. */
export function checkNowPayments(context: z.RefinementCtx, value: NowPaymentsEnvironment): void {
  const issue = (path: string, message: string): void => {
    context.addIssue({ code: "custom", path: [path], message });
  };
  const deployed = !allowsLocalSecrets(value.APP_ENV);
  const production = value.APP_ENV === "production";
  const provider = value.PAYMENT_PROVIDER;

  if (provider === "nowpayments") {
    for (const [name, field] of [
      ["NOWPAYMENTS_API_KEY", value.NOWPAYMENTS_API_KEY],
      ["NOWPAYMENTS_IPN_SECRET", value.NOWPAYMENTS_IPN_SECRET],
      ["NOWPAYMENTS_IPN_CALLBACK_URL", value.NOWPAYMENTS_IPN_CALLBACK_URL],
      ["NOWPAYMENTS_SUCCESS_URL", value.NOWPAYMENTS_SUCCESS_URL],
      ["NOWPAYMENTS_CANCEL_URL", value.NOWPAYMENTS_CANCEL_URL],
    ] as const) {
      if (field === undefined) issue(name, "NOWPayments configuration is required");
    }
  }

  if (
    value.NOWPAYMENTS_IPN_SECRET !== undefined &&
    (value.NOWPAYMENTS_IPN_SECRET === PUBLIC_MOCK_CALLBACK_SECRET ||
      (deployed && value.NOWPAYMENTS_IPN_SECRET === value.NOWPAYMENTS_API_KEY))
  ) {
    issue(
      "NOWPAYMENTS_IPN_SECRET",
      "The IPN secret must be its own private value, distinct from the API key",
    );
  }

  // Listing credentials are optional (missed-IPN recovery) but must be given as a pair.
  if (
    (value.NOWPAYMENTS_AUTH_EMAIL === undefined) !==
    (value.NOWPAYMENTS_AUTH_PASSWORD === undefined)
  ) {
    issue(
      value.NOWPAYMENTS_AUTH_EMAIL === undefined
        ? "NOWPAYMENTS_AUTH_EMAIL"
        : "NOWPAYMENTS_AUTH_PASSWORD",
      "NOWPayments listing credentials must be configured as an email and password pair",
    );
  }

  const base = parseUrl(value.NOWPAYMENTS_API_BASE_URL);
  if (base === null || (base.protocol !== "https:" && base.protocol !== "http:")) {
    issue("NOWPAYMENTS_API_BASE_URL", "NOWPayments API base URL must be an http(s) URL");
  } else {
    if (
      base.username !== "" ||
      base.password !== "" ||
      base.search !== "" ||
      base.hash !== "" ||
      (base.pathname !== "/" && base.pathname !== "")
    ) {
      issue(
        "NOWPAYMENTS_API_BASE_URL",
        "NOWPayments API base URL must be an origin without credentials, path or query",
      );
    }
    if (production && base.origin !== NOWPAYMENTS_PRODUCTION_API_URL) {
      issue(
        "NOWPAYMENTS_API_BASE_URL",
        `Production must use ${NOWPAYMENTS_PRODUCTION_API_URL} exactly`,
      );
    } else if (
      value.APP_ENV === "staging" &&
      base.origin !== NOWPAYMENTS_PRODUCTION_API_URL &&
      base.origin !== NOWPAYMENTS_SANDBOX_API_URL
    ) {
      issue(
        "NOWPAYMENTS_API_BASE_URL",
        "Staging must use the NOWPayments production or sandbox origin",
      );
    }
  }

  for (const [name, field] of [
    ["NOWPAYMENTS_IPN_CALLBACK_URL", value.NOWPAYMENTS_IPN_CALLBACK_URL],
    ["NOWPAYMENTS_SUCCESS_URL", value.NOWPAYMENTS_SUCCESS_URL],
    ["NOWPAYMENTS_CANCEL_URL", value.NOWPAYMENTS_CANCEL_URL],
    ["NOWPAYMENTS_PARTIALLY_PAID_URL", value.NOWPAYMENTS_PARTIALLY_PAID_URL],
  ] as const) {
    if (field === undefined) continue;
    const url = parseUrl(field);
    if (url === null || (url.protocol !== "https:" && url.protocol !== "http:")) {
      issue(name, "NOWPayments URLs must be http(s) URLs");
      continue;
    }
    if (url.username !== "" || url.password !== "") {
      issue(name, "NOWPayments URLs must not embed credentials");
    }
    if (deployed && url.protocol !== "https:") {
      issue(name, "Staging and production NOWPayments URLs must use HTTPS");
    }
    if (production && LOOPBACK_HOST.test(url.hostname)) {
      issue(name, "Production NOWPayments URLs must be public hosts");
    }
    if (name === "NOWPAYMENTS_IPN_CALLBACK_URL") {
      if (!url.pathname.endsWith(NOWPAYMENTS_IPN_PATH) || url.search !== "" || url.hash !== "") {
        issue(name, `The IPN callback URL must end with ${NOWPAYMENTS_IPN_PATH}`);
      }
    }
  }

  const currencies = parseNowPaymentsPayCurrencies(value.NOWPAYMENTS_PAY_CURRENCIES);
  if (!currencies.ok) {
    issue("NOWPAYMENTS_PAY_CURRENCIES", currencies.message);
  } else if (
    provider === "nowpayments" &&
    value.NOWPAYMENTS_CREATE_ENABLED === "true" &&
    currencies.value.length === 0
  ) {
    issue(
      "NOWPAYMENTS_PAY_CURRENCIES",
      "Invoice creation requires a non-empty accepted coin allowlist",
    );
  }
}
