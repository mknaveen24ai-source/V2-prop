const PREFIX = "/api/v1/support-agent/";
const ERROR_CODE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/;

export class SupportApiError extends Error {
  override readonly name = "SupportApiError";
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    message: string,
    readonly requestId?: string,
  ) {
    super(message);
  }
}

export interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  json?: unknown;
  signal?: AbortSignal | undefined;
  authenticated?: boolean;
  idempotencyKey?: string;
  csrf?: boolean;
}

type ClientOptions = {
  baseUrl?: string;
  fetchImplementation?: typeof fetch;
  readCookies?: () => string;
};
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const safeText = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 && value.length <= 500 ? value : undefined;

export function readSupportCsrf(source: string): string | undefined {
  const pair = source
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith("pf_support_csrf="));
  if (!pair) return undefined;
  try {
    return decodeURIComponent(pair.slice("pf_support_csrf=".length));
  } catch {
    return undefined;
  }
}

function baseUrl(value: string): string {
  if (!value.trim()) return "";
  const url = new URL(value.trim());
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new Error("API URL must be an HTTP or HTTPS origin.");
  return url.origin;
}

function fallback(status: number): string {
  if (status === 401) return "Your support session has ended.";
  if (status === 403) return "Permission denied for this support action.";
  if (status === 404) return "The requested record was not found.";
  if (status === 409) return "The ticket changed. Refresh its current state.";
  if (status === 429) return "Too many requests. Please retry later.";
  if (status >= 500) return "The support service is temporarily unavailable.";
  return "The request could not be completed.";
}

async function responseError(response: Response): Promise<SupportApiError> {
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    payload = undefined;
  }
  const error = object(payload) && object(payload["error"]) ? payload["error"] : undefined;
  const meta = object(payload) && object(payload["meta"]) ? payload["meta"] : undefined;
  const code = safeText(error?.["code"]);
  return new SupportApiError(
    response.status,
    code && ERROR_CODE.test(code) ? code : undefined,
    safeText(error?.["message"]) ?? fallback(response.status),
    safeText(meta?.["requestId"]),
  );
}

export function createSupportApiClient({
  baseUrl: configured = typeof import.meta.env["NEXT_PUBLIC_API_URL"] === "string"
    ? import.meta.env["NEXT_PUBLIC_API_URL"]
    : "",
  fetchImplementation = (...args) => fetch(...args),
  readCookies = () => document.cookie,
}: ClientOptions = {}) {
  const origin = baseUrl(configured);
  let refreshInFlight: Promise<unknown> | undefined;

  async function send(path: string, options: RequestOptions): Promise<unknown> {
    const expectedOrigin = origin || window.location.origin;
    let url: URL;
    try {
      url = new URL(path, expectedOrigin);
    } catch {
      throw new Error("Support API path must be root-relative.");
    }
    const rawPath = path.split("?", 1)[0] ?? "";
    const unsafe = (() => {
      try {
        return rawPath.split("/").some((segment) => {
          let decoded = segment;
          while (true) {
            const next = decodeURIComponent(decoded);
            if (next === decoded) break;
            decoded = next;
          }
          return (
            decoded === "." || decoded === ".." || decoded.includes("/") || decoded.includes("\\")
          );
        });
      } catch {
        return true;
      }
    })();
    if (
      !path.startsWith(PREFIX) ||
      path.includes("#") ||
      url.origin !== expectedOrigin ||
      !url.pathname.startsWith(PREFIX) ||
      unsafe
    )
      throw new Error("Support API path must be root-relative.");
    const method = options.method ?? "GET";
    const headers = new Headers();
    if (options.json !== undefined) headers.set("content-type", "application/json");
    if (method !== "GET" && options.csrf !== false) {
      const csrf = readSupportCsrf(readCookies());
      if (csrf) headers.set("x-csrf-token", csrf);
    }
    if (options.idempotencyKey) headers.set("idempotency-key", options.idempotencyKey);
    let response: Response;
    try {
      response = await fetchImplementation(`${origin}${path}`, {
        method,
        credentials: "include",
        headers,
        ...(options.json === undefined ? {} : { body: JSON.stringify(options.json) }),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      });
    } catch (error) {
      if (options.signal?.aborted) throw error;
      throw new SupportApiError(
        0,
        "NETWORK_ERROR",
        "Connection lost. The request outcome may be uncertain.",
      );
    }
    if (!response.ok) throw await responseError(response);
    if (response.status === 204) return undefined;
    let envelope: unknown;
    try {
      envelope = await response.json();
    } catch {
      throw new SupportApiError(
        response.status,
        "INVALID_RESPONSE",
        "The service returned an invalid response.",
      );
    }
    if (
      !object(envelope) ||
      !object(envelope["meta"]) ||
      !safeText(envelope["meta"]["requestId"]) ||
      !("data" in envelope)
    )
      throw new SupportApiError(
        response.status,
        "INVALID_RESPONSE",
        "The service returned an invalid response.",
      );
    return envelope["data"];
  }

  return {
    async request(path: string, options: RequestOptions = {}): Promise<unknown> {
      try {
        return await send(path, options);
      } catch (error) {
        if (
          !(error instanceof SupportApiError) ||
          error.status !== 401 ||
          !options.authenticated ||
          path.endsWith("/refresh")
        )
          throw error;
      }
      try {
        refreshInFlight ??= send(`${PREFIX}auth/refresh`, { method: "POST" }).finally(() => {
          refreshInFlight = undefined;
        });
        await refreshInFlight;
      } catch (error) {
        if (error instanceof SupportApiError && error.status === 401)
          window.dispatchEvent(new Event("support:session-ended"));
        throw error;
      }
      try {
        return await send(path, options);
      } catch (error) {
        if (error instanceof SupportApiError && error.status === 401)
          window.dispatchEvent(new Event("support:session-ended"));
        throw error;
      }
    },
  };
}

export const supportClient = createSupportApiClient();
