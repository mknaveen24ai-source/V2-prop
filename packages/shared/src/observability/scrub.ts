/**
 * O-01: the one PII scrubber behind every error report (API, Engine, Worker and all four SPAs).
 * It is browser-safe (no Node API, no dependency) and pure: it never mutates its input.
 *
 * Two independent layers, so a leak needs both to fail:
 *   1. by KEY   - a value under a credential, personal-data or KYC key is replaced whatever it
 *                 holds (`password`, `authorization`, `cookie`, `csrf`, `walletAddress`, `dob`, ...);
 *   2. by VALUE - any string is searched for credential and identifier shapes (JWT, bearer
 *                 tokens, API keys, emails, EVM/BTC/TRON wallet addresses, connection strings,
 *                 sensitive URL query parameters, long hex or base64 secrets).
 * Free text cannot be scrubbed of a person's name by value; no code path sends request bodies,
 * form data or user objects, and `user` / `request.data|headers|cookies` are dropped outright.
 */

export const REDACTED = "[Filtered]";

const MAX_DEPTH = 10;
const MAX_ARRAY_ITEMS = 100;
const MAX_STRING_LENGTH = 8_192;

/** Credential and secret keys: redacted everywhere. Matched against the lower-cased key with
 * every non-alphanumeric removed, so `x-csrf-token`, `X_CSRF_TOKEN` and `xCsrfToken` agree. */
const CREDENTIAL_KEY_FRAGMENTS = [
  "password",
  "passwd",
  "passphrase",
  "secret",
  "token",
  "authorization",
  "cookie",
  "csrf",
  "xsrf",
  "reauth",
  "apikey",
  "privatekey",
  "accesskey",
  "credential",
  "bearer",
  "totp",
  "signature",
  "hmac",
  "sessionid",
  "sessionkey",
  "authtag",
  "encryptionkey",
  "ciphertext",
  "proof",
];

/** Personal-data and KYC keys: redacted everywhere. */
const PERSONAL_KEY_FRAGMENTS = [
  "email",
  "firstname",
  "lastname",
  "middlename",
  "fullname",
  "givenname",
  "familyname",
  "surname",
  "legalname",
  "displayname",
  "username",
  "accountholder",
  "cardholder",
  "phone",
  "mobile",
  "dateofbirth",
  "birthdate",
  "birthday",
  "nationality",
  "citizenship",
  "residen",
  "address",
  "street",
  "postcode",
  "postalcode",
  "zipcode",
  "documentnumber",
  "documentno",
  "documentid",
  "documenttype",
  "idnumber",
  "idcard",
  "passport",
  "driverslicense",
  "driverlicense",
  "nationalid",
  "taxid",
  "taxnumber",
  "selfie",
  "kyc",
  "wallet",
  "accountnumber",
  "routingnumber",
  "cardnumber",
  "payoutdestination",
  "destination",
];

/** Short words matched only as a whole word of the key (`pin` is not `mapping`). */
const SHORT_WORD_KEYS = new Set([
  "pin",
  "otp",
  "mfa",
  "dob",
  "ssn",
  "cvv",
  "cvc",
  "dsn",
  "jwt",
  "iban",
  "swift",
  "sin",
]);

/** Keys too common as plain labels in an SDK event (`sdk.name`, `runtime.name`, ...) to redact
 * everywhere, but personal data inside user-supplied `extra`, `breadcrumbs[].data` and custom
 * contexts. */
const STRICT_ONLY_KEYS = new Set(["name", "user", "owner", "holder", "country", "city"]);

/** Never sent under any key: local variables of a stack frame. */
const NEVER_SEND_KEYS = new Set(["vars", "localvariables"]);

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** `dateOfBirth`, `date_of_birth` and `x-date-of-birth` all split into date / of / birth. */
function keyWords(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 0);
}

/** True when the value stored under `key` must not be sent. `strict` also covers generic labels. */
export function isSensitiveKey(key: string, strict = false): boolean {
  const normalized = normalizeKey(key);
  if (normalized.length === 0) return false;
  if (NEVER_SEND_KEYS.has(normalized)) return true;
  if (keyWords(key).some((word) => SHORT_WORD_KEYS.has(word))) return true;
  if (
    CREDENTIAL_KEY_FRAGMENTS.some((fragment) => normalized.includes(fragment)) ||
    PERSONAL_KEY_FRAGMENTS.some((fragment) => normalized.includes(fragment))
  )
    return true;
  return strict && STRICT_ONLY_KEYS.has(normalized);
}

// --- Value patterns ---------------------------------------------------------------------------

const JWT = /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]*/g;
const AUTH_SCHEME = /\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
/** EVM address (40 hex) and 32-byte hex keys / transaction hashes (64 hex) with the 0x prefix. */
const EVM = /\b0x[a-fA-F0-9]{40}(?:[a-fA-F0-9]{24})?\b/g;
const BITCOIN_LEGACY = /\b[13][a-km-zA-HJ-NP-Z1-9]{25,34}\b/g;
const BITCOIN_BECH32 = /\b(?:bc|tb)1[a-z0-9]{11,87}\b/gi;
const TRON = /\bT[1-9A-HJ-NP-Za-km-z]{33}\b/g;
/** Provider keys by shape: Resend `re_`, Stripe-style `sk_live_`, GitHub, Slack, AWS, Sentry. */
const API_KEY =
  /\b(?:re_[A-Za-z0-9]{16,}|(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{8,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|sntry[su]_[A-Za-z0-9+/=_-]{16,})\b/g;
const HEX_SECRET = /\b[a-fA-F0-9]{64,}\b/g;
/** One-time tokens are `base64url` of 32 random bytes (43 characters): any long mixed
 * letter/digit run is treated as a secret, wherever it sits (query, path, free text). */
const LONG_TOKEN = /(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{40,}(?![A-Za-z0-9_-])/g;
/** Canonical base64 of 32 bytes (the repository's secret and key format). */
const BASE64_KEY = /(?<![A-Za-z0-9+/])[A-Za-z0-9+/]{43}=(?![A-Za-z0-9+/=])/g;
const CONNECTION_STRING =
  /\b(?:postgres(?:ql)?|rediss?|mysql|mongodb(?:\+srv)?|amqps?):\/\/[^\s'"<>)]+/gi;
const COOKIE_PAIR = /\b(pf_[A-Za-z0-9_]+|connect\.sid|session(?:id)?)=[^;\s,]+/gi;
const URL_CREDENTIALS = /\b(https?:\/\/)[^\s/@:]+:[^\s/@]+@/gi;
const KEY_VALUE_PAIR =
  /\b([A-Za-z][A-Za-z0-9_.-]{1,40})(\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s,;&"'}\]]+)/g;
const QUERY_PARAMETER = /([?&#;]|\\u0026)([A-Za-z0-9_.%-]{1,64})=([^&#\s"']*)/g;

/** A base58 shape is only a wallet when it mixes letters and digits and is not plain hex (so
 * event ids, trace ids and words are left alone). */
function redactBase58(match: string): string {
  return /[A-Za-z]/.test(match) && /\d/.test(match) && !/^[a-fA-F0-9]+$/.test(match)
    ? REDACTED
    : match;
}

/** Redacts every credential/identifier shape in one string. Order matters: the broad
 * containers (connection strings, cookies) go before the identifiers they hold. */
export function scrubString(input: string): string {
  let value = input.length > MAX_STRING_LENGTH ? `${input.slice(0, MAX_STRING_LENGTH)}...` : input;
  value = value.replace(CONNECTION_STRING, REDACTED);
  value = value.replace(URL_CREDENTIALS, `$1${REDACTED}@`);
  value = value.replace(COOKIE_PAIR, `$1=${REDACTED}`);
  value = value.replace(
    QUERY_PARAMETER,
    (match: string, separator: string, name: string, parameter: string) => {
      let decoded = name;
      try {
        decoded = decodeURIComponent(name);
      } catch {
        // keep the raw name
      }
      return isSensitiveKey(decoded, true) || parameter.includes("@")
        ? `${separator}${name}=${REDACTED}`
        : match;
    },
  );
  value = value.replace(
    KEY_VALUE_PAIR,
    (match: string, key: string, joiner: string, text: string) =>
      isSensitiveKey(key) && !text.startsWith(REDACTED.slice(0, -1))
        ? `${key}${joiner}${text.startsWith('"') ? `"${REDACTED}"` : text.startsWith("'") ? `'${REDACTED}'` : REDACTED}`
        : match,
  );
  value = value.replace(JWT, REDACTED);
  value = value.replace(AUTH_SCHEME, (_match: string, scheme: string) => `${scheme} ${REDACTED}`);
  value = value.replace(API_KEY, REDACTED);
  value = value.replace(EMAIL, REDACTED);
  value = value.replace(EVM, REDACTED);
  value = value.replace(BITCOIN_BECH32, REDACTED);
  value = value.replace(BITCOIN_LEGACY, redactBase58);
  value = value.replace(TRON, redactBase58);
  value = value.replace(HEX_SECRET, REDACTED);
  value = value.replace(BASE64_KEY, REDACTED);
  value = value.replace(LONG_TOKEN, (match: string) =>
    /[A-Za-z]/.test(match) && /\d/.test(match) ? REDACTED : match,
  );
  return value;
}

// --- Structured values ------------------------------------------------------------------------

export interface ScrubOptions {
  /** Also redact generic label keys (`name`, `owner`, `country`, ...). For user-supplied data. */
  readonly strict?: boolean;
}

/** Deeply scrubs any JSON-like value: keys first, then string contents. */
export function scrubValue(value: unknown, options: ScrubOptions = {}): unknown {
  return scrubNode(value, options.strict === true, 0, new WeakSet<object>());
}

function scrubNode(value: unknown, strict: boolean, depth: number, seen: WeakSet<object>): unknown {
  if (typeof value === "string") return scrubString(value);
  if (value === null || typeof value !== "object") {
    return typeof value === "function" || typeof value === "symbol" ? undefined : value;
  }
  if (depth >= MAX_DEPTH) return REDACTED;
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Error) {
    return {
      name: value.name,
      message: scrubString(value.message),
      ...(value.stack === undefined ? {} : { stack: scrubString(value.stack) }),
    };
  }
  if (Array.isArray(value)) {
    return value
      .slice(0, MAX_ARRAY_ITEMS)
      .map((entry: unknown) => scrubNode(entry, strict, depth + 1, seen));
  }
  const output: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    output[key] = isSensitiveKey(key, strict)
      ? REDACTED
      : scrubNode(entry, strict, depth + 1, seen);
  }
  return output;
}

/** Strips the credentials from a URL: userinfo, sensitive query parameters and fragments that
 * look like OAuth-style token carriers. Non-URL input falls back to `scrubString`. */
export function scrubUrl(input: string): string {
  return scrubString(input);
}

// --- Sentry-shaped events ---------------------------------------------------------------------

type EventRecord = Record<string, unknown>;

/** Contexts the SDKs fill themselves; their `name` fields are product names, not people. */
const STANDARD_CONTEXTS = new Set([
  "app",
  "browser",
  "culture",
  "device",
  "os",
  "runtime",
  "trace",
  "cloud_resource",
  "response",
  "state",
]);

function isRecord(value: unknown): value is EventRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function omit(record: EventRecord, key: string): EventRecord {
  return Object.fromEntries(Object.entries(record).filter(([name]) => name !== key));
}

function scrubFrames(frames: unknown): unknown {
  if (!Array.isArray(frames)) return frames;
  return frames.map((frame: unknown) => {
    if (!isRecord(frame)) return frame;
    // Local variables hold whatever the function was working on: never send them.
    return scrubValue(omit(frame, "vars"));
  });
}

function scrubException(exception: unknown): unknown {
  if (!isRecord(exception) || !Array.isArray(exception["values"])) return scrubValue(exception);
  return {
    ...exception,
    values: (exception["values"] as unknown[]).map((entry: unknown) => {
      if (!isRecord(entry)) return scrubValue(entry);
      const { stacktrace, mechanism, ...rest } = entry;
      return {
        ...(scrubValue(rest) as EventRecord),
        ...(isRecord(stacktrace)
          ? { stacktrace: { ...stacktrace, frames: scrubFrames(stacktrace["frames"]) } }
          : {}),
        ...(mechanism === undefined ? {} : { mechanism: scrubValue(mechanism, { strict: true }) }),
      };
    }),
  };
}

function scrubRequest(request: unknown): unknown {
  if (!isRecord(request)) return undefined;
  // Only the method and a scrubbed URL survive: no body, headers, cookies or query string.
  const url = request["url"];
  const method = request["method"];
  return {
    ...(typeof method === "string" ? { method: scrubString(method) } : {}),
    ...(typeof url === "string" ? { url: scrubUrl(url.split("#")[0] ?? url) } : {}),
  };
}

function scrubContexts(contexts: unknown): unknown {
  if (!isRecord(contexts)) return undefined;
  return Object.fromEntries(
    Object.entries(contexts).map(([key, context]) => [
      key,
      isSensitiveKey(key, true)
        ? REDACTED
        : scrubValue(context, { strict: !STANDARD_CONTEXTS.has(key) }),
    ]),
  );
}

/** Scrubs one breadcrumb (console, fetch, navigation, click ...). Never returns a breadcrumb that
 * still carries request or response bodies. */
export function scrubBreadcrumb<T extends object>(breadcrumb: T): T {
  const source = breadcrumb as EventRecord;
  const { data, message, ...rest } = source;
  return {
    ...(scrubValue(rest) as EventRecord),
    ...(typeof message === "string" ? { message: scrubString(message) } : {}),
    ...(data === undefined ? {} : { data: scrubValue(data, { strict: true }) }),
  } as T;
}

/** Event fields written by the SDK itself (identifiers, versions, debug images): copied as is, so
 * a value pattern can never corrupt an event id or a release name. */
const SDK_OWNED_ROOT_KEYS = [
  "event_id",
  "timestamp",
  "start_timestamp",
  "platform",
  "level",
  "type",
  "sdk",
  "debug_meta",
  "modules",
  "release",
  "dist",
  "environment",
  "server_name",
] as const;

/** The `beforeSend` of every SDK in the repository. Returns a scrubbed copy. */
export function scrubEvent<T extends object>(event: T): T {
  const source = event as EventRecord;
  // `user` is dropped by omission: it is never copied below.
  const { request, extra, contexts, breadcrumbs, exception, message, logentry, tags, ...rest } =
    omit(source, "user");
  const owned: EventRecord = {};
  for (const key of SDK_OWNED_ROOT_KEYS) {
    if (key in rest) {
      owned[key] = rest[key];
      delete rest[key];
    }
  }
  const output: EventRecord = { ...(scrubValue(rest) as EventRecord), ...owned };
  if (typeof message === "string") output["message"] = scrubString(message);
  if (isRecord(logentry)) output["logentry"] = scrubValue(logentry);
  if (exception !== undefined) output["exception"] = scrubException(exception);
  if (request !== undefined) output["request"] = scrubRequest(request);
  if (extra !== undefined) output["extra"] = scrubValue(extra, { strict: true });
  if (contexts !== undefined) output["contexts"] = scrubContexts(contexts);
  if (tags !== undefined) output["tags"] = scrubValue(tags);
  if (Array.isArray(breadcrumbs)) {
    output["breadcrumbs"] = breadcrumbs
      .slice(-100)
      .map((breadcrumb: unknown) =>
        isRecord(breadcrumb) ? scrubBreadcrumb(breadcrumb) : scrubValue(breadcrumb),
      );
  } else if (isRecord(breadcrumbs) && Array.isArray(breadcrumbs["values"])) {
    output["breadcrumbs"] = {
      ...breadcrumbs,
      values: (breadcrumbs["values"] as unknown[])
        .slice(-100)
        .map((breadcrumb: unknown) =>
          isRecord(breadcrumb) ? scrubBreadcrumb(breadcrumb) : scrubValue(breadcrumb),
        ),
    };
  }
  return output as T;
}
