import { describe, expect, it } from "vitest";
import {
  REDACTED,
  buildSentryOptions,
  isSensitiveKey,
  isSentryDsn,
  scrubBreadcrumb,
  scrubEvent,
  scrubString,
  scrubValue,
  sentryIngestOrigin,
} from "./index.js";

// Fixtures: shapes only, none of these is a real credential or person.
const EMAIL = "trader.jane+kyc@example.co.uk";
const JWT =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwic2lkIjoiYWJjIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk0";
const BEARER = "Bearer 3f9a1c7e5b2d4a608f1e9c3b7d5a2f40";
const CSRF = "csrf_9aXk2LqPz7Vn4TmR8sYb1Wc3Df6Gh0Jk";
const REAUTH = "reauth.proof.8f14e45fceea167a5a36dedd4bea2543";
const API_KEY = "re_AbCdEfGhIjKlMnOpQrStUvWx";
const SECRET_BASE64 = "q83YxnQx9m2sT0r1B7yZkVwLhGdE5aPcJtUoN4bXiF8=";
const HEX_SECRET = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";
const EVM = "0x52908400098527886E0F7030069857D2E4169EE7";
const BTC_LEGACY = "1BoatSLRHtKNngkdXEeobR76b53LETtpyT";
const BTC_BECH32 = "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq";
const TRON = "TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL";
const ONE_TIME_TOKEN = "Zq3vN8xR1mTk5Yc7Wd2Pb9LsHf4GjA6eUoXiCnV0tBw";
const COOKIE = "pf_trader_access=abc123sessionvalue";
const LEAKS = [
  EMAIL,
  JWT,
  "3f9a1c7e5b2d4a608f1e9c3b7d5a2f40",
  CSRF,
  REAUTH,
  API_KEY,
  SECRET_BASE64,
  HEX_SECRET,
  EVM,
  BTC_LEGACY,
  BTC_BECH32,
  TRON,
  ONE_TIME_TOKEN,
  "abc123sessionvalue",
  "Jane Q. Trader",
  "AB1234567",
  "1990-04-12",
  "221B Baker Street",
  "hunter2hunter2",
  "s3cr3t-db-password",
] as const;

function leaked(value: unknown): string[] {
  const text = JSON.stringify(value);
  return LEAKS.filter((leak) => text.includes(leak));
}

describe("scrubString: by value", () => {
  it.each([
    ["an email address", `failed for ${EMAIL} twice`],
    ["a JWT", `jwt ${JWT} rejected`],
    ["a bearer token", `header was ${BEARER}`],
    ["a provider API key", `using ${API_KEY} against the API`],
    ["a canonical base64 key", `key=${SECRET_BASE64}`],
    ["a hex secret", `digest ${HEX_SECRET}`],
    ["an EVM wallet address", `payout to ${EVM} failed`],
    ["a legacy Bitcoin address", `payout to ${BTC_LEGACY} failed`],
    ["a bech32 Bitcoin address", `payout to ${BTC_BECH32} failed`],
    ["a TRON address", `payout to ${TRON} failed`],
    ["a one-time token in a URL path", `GET /reset-password/${ONE_TIME_TOKEN} 500`],
    ["a session cookie pair", `cookie: ${COOKIE}; theme=dark`],
  ])("redacts %s", (_name, text) => {
    const scrubbed = scrubString(text);
    expect(scrubbed).toContain(REDACTED);
    expect(leaked(scrubbed)).toEqual([]);
  });

  it("redacts connection-string credentials but keeps the sentence readable", () => {
    const scrubbed = scrubString(
      "connect ECONNREFUSED postgresql://propventuras:s3cr3t-db-password@db.internal:5432/propventuras?sslmode=require",
    );
    expect(scrubbed).not.toContain("s3cr3t-db-password");
    expect(scrubbed).toMatch(/^connect ECONNREFUSED /);
  });

  it("redacts sensitive query parameters and keeps the harmless ones", () => {
    const scrubbed = scrubString(
      `https://app.example.com/verify-email?token=${ONE_TIME_TOKEN}&email=${EMAIL}&page=2&tab=orders`,
    );
    expect(leaked(scrubbed)).toEqual([]);
    expect(scrubbed).toContain("page=2");
    expect(scrubbed).toContain("tab=orders");
    expect(scrubbed).toContain(`token=${REDACTED}`);
  });

  it("redacts key=value and key: value credentials in free text", () => {
    const scrubbed = scrubString('login failed password=hunter2hunter2 apiKey: "x" order=15');
    expect(scrubbed).not.toContain("hunter2hunter2");
    expect(scrubbed).toContain("order=15");
  });

  it("leaves ordinary diagnostics alone", () => {
    const text =
      "TypeError: Cannot read properties of undefined (reading 'balance') at OrderService.place (/app/dist/orders.js:120:15)";
    expect(scrubString(text)).toBe(text);
    const ids = "event 4a1b2c3d4e5f60718293a4b5c6d7e8f9 trace 5b1f9d8c7a6e4d3c2b1a0f9e8d7c6b5a";
    expect(scrubString(ids)).toBe(ids);
  });
});

describe("scrubValue: by key, nested", () => {
  it.each([
    "password",
    "newPassword",
    "authorization",
    "Authorization",
    "cookie",
    "set-cookie",
    "x-csrf-token",
    "csrfToken",
    "pf_csrf",
    "x-admin-reauth-proof",
    "reauthProof",
    "accessToken",
    "refresh_token",
    "apiKey",
    "x-api-key",
    "RESEND_API_KEY",
    "INTERNAL_SERVICE_AUTH_SECRET",
    "totp",
    "otp",
    "walletAddress",
    "payoutDestination",
    "email",
    "userEmail",
    "firstName",
    "last_name",
    "fullName",
    "dateOfBirth",
    "dob",
    "nationality",
    "address",
    "streetAddress",
    "documentNumber",
    "idNumber",
    "passportNumber",
    "taxId",
    "kycDocument",
    "phone",
    "iban",
    "DATABASE_URL_DSN",
  ])("redacts the value under the key %s", (key) => {
    expect(isSensitiveKey(key)).toBe(true);
    expect(scrubValue({ [key]: "anything at all", other: "kept" })).toEqual({
      [key]: REDACTED,
      other: "kept",
    });
  });

  it.each(["mapping", "footprint", "pinned", "route", "status", "orderId", "symbol", "eventId"])(
    "keeps the harmless key %s",
    (key) => {
      expect(isSensitiveKey(key)).toBe(false);
    },
  );

  it("only treats generic labels such as name as personal data in strict (user-supplied) data", () => {
    expect(scrubValue({ name: "TypeError" })).toEqual({ name: "TypeError" });
    expect(scrubValue({ name: "Jane Q. Trader" }, { strict: true })).toEqual({ name: REDACTED });
  });

  it("scrubs arrays and deeply nested objects, by key and by value together", () => {
    const input = {
      level1: {
        level2: [
          { note: `contact ${EMAIL}`, wallet: EVM },
          { nested: { deeper: { authorization: BEARER, memo: `to ${BTC_LEGACY}` } } },
        ],
      },
    };
    const scrubbed = scrubValue(input);
    expect(leaked(scrubbed)).toEqual([]);
    expect(JSON.stringify(scrubbed)).toContain("level2");
  });

  it("does not mutate its input and survives cycles", () => {
    const input: Record<string, unknown> = { email: EMAIL, list: [EMAIL] };
    input["self"] = input;
    const before = JSON.stringify({ email: EMAIL, list: [EMAIL] });
    const scrubbed = scrubValue(input) as Record<string, unknown>;
    expect(scrubbed["self"]).toBe("[Circular]");
    expect(JSON.stringify({ email: input["email"], list: input["list"] })).toBe(before);
  });
});

/** Reads a nested value of a scrubbed event by path (assertions only). */
function at(value: unknown, ...path: readonly (string | number)[]): unknown {
  let current = value;
  for (const step of path) {
    if (typeof current !== "object" || current === null) return undefined;
    current = (current as Record<string | number, unknown>)[step];
  }
  return current;
}

/** An event shaped like what @sentry/node and @sentry/browser really build, loaded with leaks. */
function hostileEvent(): Record<string, unknown> {
  return {
    event_id: "1a2b3c4d5e6f708192a3b4c5d6e7f809",
    timestamp: 1_760_000_000.5,
    platform: "node",
    level: "error",
    release: "prop-venturas-api@sha-abc1234",
    environment: "production",
    server_name: "api",
    sdk: { name: "sentry.javascript.node", version: "10.76.2" },
    message: `Payout failed for ${EMAIL} to ${EVM}`,
    user: { id: "u-1", email: EMAIL, username: "Jane Q. Trader", ip_address: "203.0.113.9" },
    request: {
      method: "POST",
      url: `https://app.example.com/api/v1/auth/reset-password?token=${ONE_TIME_TOKEN}&email=${EMAIL}#frag`,
      query_string: `token=${ONE_TIME_TOKEN}`,
      headers: {
        authorization: BEARER,
        cookie: COOKIE,
        "x-csrf-token": CSRF,
        "x-admin-reauth-proof": REAUTH,
        "user-agent": "Mozilla/5.0",
      },
      cookies: { pf_trader_access: "abc123sessionvalue" },
      data: { password: "hunter2hunter2", fullName: "Jane Q. Trader" },
    },
    tags: { service: "api", route: "/api/v1/payouts/:id", contact: EMAIL },
    extra: {
      kyc: {
        documentNumber: "AB1234567",
        dateOfBirth: "1990-04-12",
        nationality: "GB",
        address: "221B Baker Street",
        name: "Jane Q. Trader",
      },
      wallet: { evm: EVM, btc: BTC_LEGACY, bech32: BTC_BECH32, tron: TRON },
      apiKey: API_KEY,
      secrets: [SECRET_BASE64, HEX_SECRET, JWT],
    },
    contexts: {
      runtime: { name: "node", version: "v22.23.4" },
      app: { app_name: "api" },
      custom: { name: "Jane Q. Trader", note: `from ${EMAIL}`, accessToken: JWT },
    },
    breadcrumbs: [
      {
        type: "http",
        category: "fetch",
        message: `GET https://x.example/verify?token=${ONE_TIME_TOKEN}`,
        data: {
          url: `https://x.example/a?email=${EMAIL}`,
          authorization: BEARER,
          status_code: 200,
        },
      },
      { category: "console", message: `login ${EMAIL} password=hunter2hunter2` },
    ],
    exception: {
      values: [
        {
          type: "Error",
          value: `duplicate key value violates unique constraint "users_email_key" Key (email)=(${EMAIL})`,
          mechanism: { type: "generic", data: { name: "Jane Q. Trader" } },
          stacktrace: {
            frames: [
              {
                filename: "/app/dist/main.js",
                function: "PayoutService.request",
                lineno: 10,
                vars: { email: EMAIL, token: JWT, wallet: EVM },
              },
            ],
          },
        },
      ],
    },
  };
}

describe("scrubEvent: a hostile event", () => {
  it("contains none of the leaked values after scrubbing", () => {
    const scrubbed = scrubEvent(hostileEvent());
    expect(leaked(scrubbed)).toEqual([]);
  });

  it("drops the user, request body/headers/cookies and frame variables entirely", () => {
    const scrubbed = scrubEvent(hostileEvent());
    expect(at(scrubbed, "user")).toBeUndefined();
    expect(at(scrubbed, "request")).toEqual({
      method: "POST",
      url: `https://app.example.com/api/v1/auth/reset-password?token=${REDACTED}&email=${REDACTED}`,
    });
    const frame = at(scrubbed, "exception", "values", 0, "stacktrace", "frames", 0);
    expect(at(frame, "vars")).toBeUndefined();
    expect(at(frame, "function")).toBe("PayoutService.request");
  });

  it("keeps what an engineer needs to triage: ids, release, environment, route, stack shape", () => {
    const scrubbed = scrubEvent(hostileEvent());
    expect(at(scrubbed, "event_id")).toBe("1a2b3c4d5e6f708192a3b4c5d6e7f809");
    expect(at(scrubbed, "release")).toBe("prop-venturas-api@sha-abc1234");
    expect(at(scrubbed, "environment")).toBe("production");
    expect(at(scrubbed, "sdk")).toEqual({ name: "sentry.javascript.node", version: "10.76.2" });
    expect(at(scrubbed, "tags", "route")).toBe("/api/v1/payouts/:id");
    expect(at(scrubbed, "contexts", "runtime")).toEqual({ name: "node", version: "v22.23.4" });
    expect(at(scrubbed, "exception", "values", 0, "type")).toBe("Error");
    expect(at(scrubbed, "exception", "values", 0, "stacktrace", "frames", 0, "lineno")).toBe(10);
    expect(at(scrubbed, "breadcrumbs", 0, "data", "status_code")).toBe(200);
  });

  it("does not mutate the event it was given", () => {
    const event = hostileEvent();
    const before = JSON.stringify(event);
    scrubEvent(event);
    expect(JSON.stringify(event)).toBe(before);
  });

  it("scrubs a breadcrumb's data in strict mode and its message by value", () => {
    const scrubbed = scrubBreadcrumb({
      category: "ui.click",
      message: `clicked ${EMAIL}`,
      data: { name: "Jane Q. Trader", nodeId: 4 },
    });
    expect(leaked(scrubbed)).toEqual([]);
    expect(scrubbed.data).toEqual({ name: REDACTED, nodeId: 4 });
  });
});

describe("buildSentryOptions", () => {
  const dsn = "https://0123456789abcdef@o123456.ingest.sentry.io/4500000000";

  it("is undefined (error tracking fully off) without a DSN, blank, or a malformed one", () => {
    for (const value of [undefined, "", "   ", "not-a-dsn", "ftp://k@host/1"]) {
      expect(
        buildSentryOptions({ dsn: value, release: "r", environment: "production", service: "api" }),
      ).toBeUndefined();
    }
  });

  it("never enables default PII and tags the release, environment and service", () => {
    const options = buildSentryOptions({
      dsn,
      release: "prop-venturas-api:sha-abc",
      environment: "production",
      service: "api",
    });
    expect(options).toMatchObject({
      dsn,
      release: "prop-venturas-api:sha-abc",
      environment: "production",
      sendDefaultPii: false,
      initialScope: { tags: { service: "api" } },
    });
    expect(options).not.toHaveProperty("tracesSampleRate");
    expect(options?.beforeSend(hostileEvent())).toSatisfy(
      (event: object) => leaked(event).length === 0,
    );
    expect(options?.beforeBreadcrumb({ message: EMAIL })).toEqual({ message: REDACTED });
  });

  it("derives the ingest origin the edge CSP has to allow from the DSN", () => {
    expect(isSentryDsn(dsn)).toBe(true);
    expect(sentryIngestOrigin(dsn)).toBe("https://o123456.ingest.sentry.io");
  });
});
