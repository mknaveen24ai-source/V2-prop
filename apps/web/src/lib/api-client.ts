const TRADER_CSRF_COOKIE = "pf_csrf";
const CSRF_HEADER = "x-csrf-token";
const ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/;
const MUTATION_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** L-03 (D-09): dispatched on `window` when the API refuses a request until the trader accepts
 * new policy versions; the policy acceptance gate listens for it and opens its dialog. */
export const POLICY_ACCEPTANCE_REQUIRED_EVENT = "prop-venturas:policy-acceptance-required";

type ApiMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface ApiValidationIssue {
  readonly path: string;
  readonly code: string;
}

export interface NormalizedApiError {
  readonly status: number;
  readonly code: string | undefined;
  readonly message: string;
  readonly validation: readonly ApiValidationIssue[] | undefined;
}

export class ApiClientError extends Error {
  override readonly name = "ApiClientError";
  readonly status: number;
  readonly code: string | undefined;
  readonly validation: readonly ApiValidationIssue[] | undefined;

  constructor(error: NormalizedApiError) {
    super(error.message);
    this.status = error.status;
    this.code = error.code;
    this.validation = error.validation;
  }
}

export interface ApiRequestOptions extends Omit<
  RequestInit,
  "body" | "credentials" | "headers" | "method"
> {
  readonly method?: ApiMethod;
  readonly headers?: HeadersInit;
  readonly json?: unknown;
}

interface ApiClientOptions {
  readonly baseUrl: string;
  readonly fetchImplementation?: typeof fetch;
  readonly readCookies?: () => string;
}

export interface ApiClient {
  readonly request: <ResponseBody>(
    path: string,
    options?: ApiRequestOptions,
  ) => Promise<ResponseBody>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safeMessage(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const message = value.trim();
  return message.length > 0 && message.length <= 500 ? message : undefined;
}

function safeCode(value: unknown): string | undefined {
  return typeof value === "string" && ERROR_CODE_PATTERN.test(value) ? value : undefined;
}

function safeValidation(value: unknown): readonly ApiValidationIssue[] | undefined {
  if (!Array.isArray(value)) return undefined;

  const issues = value.flatMap((issue): ApiValidationIssue[] => {
    if (!isRecord(issue)) return [];
    const path = safeMessage(issue["path"]);
    const code = safeMessage(issue["code"]);
    return path === undefined || code === undefined ? [] : [{ path, code }];
  });

  return issues.length === 0 ? undefined : issues;
}

function fallbackMessage(status: number): string {
  if (status === 401) return "Authentication is required.";
  if (status === 403) return "This request is not allowed.";
  if (status === 404) return "The requested resource was not found.";
  if (status === 429) return "Too many requests. Try again shortly.";
  if (status >= 500) return "The service is temporarily unavailable.";
  return "The request could not be completed.";
}

export async function normalizeApiError(response: Response): Promise<NormalizedApiError> {
  let payload: unknown;

  try {
    payload = await response.json();
  } catch {
    payload = undefined;
  }

  const envelope = isRecord(payload) ? payload : undefined;
  const error =
    envelope !== undefined && isRecord(envelope["error"]) ? envelope["error"] : undefined;

  return {
    status: response.status,
    code: safeCode(error?.["code"]),
    message: safeMessage(error?.["message"]) ?? fallbackMessage(response.status),
    validation: safeValidation(error?.["details"]),
  };
}

export function readCookie(name: string, cookieSource: string): string | undefined {
  const prefix = `${name}=`;
  const match = cookieSource
    .split(";")
    .map((entry) => entry.trim())
    .find((entry) => entry.startsWith(prefix));

  if (match === undefined) return undefined;

  const value = match.slice(prefix.length);
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function normalizeBaseUrl(value: string): string {
  const configuredValue = value.trim();
  if (configuredValue === "") return "";

  const url = new URL(configuredValue);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("NEXT_PUBLIC_API_URL must use HTTP or HTTPS");
  }
  return url.href.replace(/\/+$/, "");
}

export function getPublicApiBaseUrl(
  value: string | undefined = import.meta.env.NEXT_PUBLIC_API_URL,
): string {
  return normalizeBaseUrl(value ?? "");
}

export function createApiClient({
  baseUrl,
  fetchImplementation: customFetch,
  readCookies = () => document.cookie,
}: ApiClientOptions): ApiClient {
  const normalizedBaseUrl = normalizeBaseUrl(baseUrl);
  // Callers create a new client per call, so the default fetch must not be a fresh function each
  // time: the in-flight table is shared per fetch implementation (one table per underlying fetch, looked up at call time).
  const fetchImplementation: typeof fetch = customFetch ?? ((...args) => window.fetch(...args));

  async function perform<ResponseBody>(path: string, options: ApiRequestOptions) {
    const { method = "GET", headers: initialHeaders, json, ...requestOptions } = options;
    const headers = new Headers(initialHeaders);
    let body: BodyInit | undefined;

    if (json !== undefined) {
      headers.set("content-type", "application/json");
      body = JSON.stringify(json);
    }

    if (MUTATION_METHODS.has(method)) {
      const csrfToken = readCookie(TRADER_CSRF_COOKIE, readCookies());
      if (csrfToken !== undefined) headers.set(CSRF_HEADER, csrfToken);
    }

    let response: Response;
    try {
      response = await fetchImplementation(`${normalizedBaseUrl}${path}`, {
        ...requestOptions,
        ...(body === undefined ? {} : { body }),
        credentials: "include",
        headers,
        method,
      });
    } catch {
      throw new ApiClientError({
        status: 0,
        code: "NETWORK_ERROR",
        message: "Unable to reach the service.",
        validation: undefined,
      });
    }

    if (!response.ok) {
      const error = await normalizeApiError(response);
      if (error.code === "POLICY_ACCEPTANCE_REQUIRED" && typeof window !== "undefined") {
        window.dispatchEvent(new Event(POLICY_ACCEPTANCE_REQUIRED_EVENT));
      }
      throw new ApiClientError(error);
    }

    if (response.status === 204) return undefined as ResponseBody;

    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.includes("application/json")) return undefined as ResponseBody;

    try {
      return (await response.json()) as ResponseBody;
    } catch {
      throw new ApiClientError({
        status: response.status,
        code: "INVALID_RESPONSE",
        message: "The service returned an invalid response.",
        validation: undefined,
      });
    }
  }

  return {
    request<ResponseBody>(path: string, options: ApiRequestOptions = {}): Promise<ResponseBody> {
      if (!path.startsWith("/") || path.startsWith("//")) {
        return Promise.reject(new Error("API paths must be root-relative"));
      }

      let inflight: Map<string, Promise<unknown>>;
      try {
        inflight = inflightFor(customFetch ?? (window as { fetch: typeof fetch }).fetch);
      } catch {
        return perform<ResponseBody>(path, options);
      }
      const isPlainGet =
        (options.method ?? "GET") === "GET" &&
        options.json === undefined &&
        Object.keys(options).every((key) => key === "method" || key === "headers");
      if (!isPlainGet) {
        // Anything that can change server state ends sharing, so a GET sent after a
        // mutation can never join a GET that started before it.
        if ((options.method ?? "GET") !== "GET") inflight.clear();
        return perform<ResponseBody>(path, options);
      }

      // In-flight de-duplication only, not a cache. A GET joins an identical GET only if that
      // one was sent in the same turn of the event loop (several components asking for the same
      // data while one screen mounts) and has not settled. The entry is removed when the turn
      // ends or the request settles, whichever is first, so no response is ever reused.
      // A request with an AbortSignal (or any other fetch option) is never shared, so one
      // caller's abort cannot cancel another caller's request.
      let key: string;
      try {
        key = inflightKey(`${normalizedBaseUrl}${path}`, options.headers);
      } catch {
        // Fail safe: an unusable key means no sharing, and the failure reaches the caller as a
        // rejection from perform, as it did before de-duplication existed.
        return perform<ResponseBody>(path, options);
      }
      const existing = inflight.get(key) as Promise<ResponseBody> | undefined;
      if (existing !== undefined) return existing;

      const created: Promise<ResponseBody> = perform<ResponseBody>(path, options).finally(() => {
        if (inflight.get(key) === created) inflight.delete(key);
      });
      inflight.set(key, created);
      queueMicrotask(() => {
        if (inflight.get(key) === created) inflight.delete(key);
      });
      return created;
    },
  };
}

const inflightByFetch = new WeakMap<object, Map<string, Promise<unknown>>>();

function inflightFor(fetchImplementation: typeof fetch): Map<string, Promise<unknown>> {
  let map = inflightByFetch.get(fetchImplementation);
  if (map === undefined) {
    map = new Map();
    inflightByFetch.set(fetchImplementation, map);
  }
  return map;
}

function inflightKey(url: string, headers: HeadersInit | undefined): string {
  const entries = [...new Headers(headers).entries()].sort(([a], [b]) => (a < b ? -1 : 1));
  return `GET ${url} ${JSON.stringify(entries)}`;
}

export function createPublicApiClient(): ApiClient {
  return createApiClient({ baseUrl: getPublicApiBaseUrl() });
}
