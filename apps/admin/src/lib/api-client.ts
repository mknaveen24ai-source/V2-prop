const API_PREFIX = "/api/v1/admin/";
const MUTATIONS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const ERROR_CODE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/;

export class AdminApiError extends Error {
  override readonly name = "AdminApiError";
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    message: string,
    readonly requestId: string | undefined = undefined,
  ) {
    super(message);
  }
}

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
export interface RequestOptions {
  readonly method?: Method;
  readonly json?: unknown;
  readonly signal?: AbortSignal | undefined;
  readonly authenticated?: boolean;
  readonly headers?: Readonly<Record<string, string>>;
}

interface ClientOptions {
  readonly baseUrl?: string;
  readonly fetchImplementation?: typeof fetch;
  readonly readCookies?: () => string;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safeText(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 && value.length <= 500 ? value : undefined;
}

export function readCsrfCookie(source: string): string | undefined {
  const item = source
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith("pf_csrf="));
  if (item === undefined) return undefined;
  try {
    return decodeURIComponent(item.slice("pf_csrf=".length));
  } catch {
    return undefined;
  }
}

export function normalizeBaseUrl(value: string): string {
  if (value.trim() === "") return "";
  let parsed: URL;
  try {
    parsed = new URL(value.trim());
  } catch {
    throw new Error("NEXT_PUBLIC_API_URL must be an HTTP or HTTPS origin");
  }
  if (
    !["http:", "https:"].includes(parsed.protocol) ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== "/" ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error("NEXT_PUBLIC_API_URL must be an HTTP or HTTPS origin");
  }
  return parsed.origin;
}

function configuredBaseUrl(): string {
  const value: unknown = import.meta.env["NEXT_PUBLIC_API_URL"];
  return typeof value === "string" ? value : "";
}

function fallback(status: number): string {
  if (status === 401) return "Your admin session has ended.";
  if (status === 403) return "This action is not allowed.";
  if (status === 404) return "The requested record was not found.";
  if (status >= 500) return "The service is temporarily unavailable.";
  return "The request could not be completed.";
}

async function responseError(response: Response): Promise<AdminApiError> {
  let value: unknown;
  try {
    value = await response.json();
  } catch {
    value = undefined;
  }
  const envelope = record(value) ? value : undefined;
  const error = record(envelope?.["error"]) ? envelope["error"] : undefined;
  const meta = record(envelope?.["meta"]) ? envelope["meta"] : undefined;
  const code = safeText(error?.["code"]);
  return new AdminApiError(
    response.status,
    code !== undefined && ERROR_CODE.test(code) ? code : undefined,
    safeText(error?.["message"]) ?? fallback(response.status),
    safeText(meta?.["requestId"]),
  );
}

export function createAdminApiClient({
  baseUrl = configuredBaseUrl(),
  fetchImplementation = (...args) => fetch(...args),
  readCookies = () => document.cookie,
}: ClientOptions = {}) {
  const origin = normalizeBaseUrl(baseUrl);

  async function send(path: string, options: RequestOptions): Promise<unknown> {
    const expectedOrigin = origin || window.location.origin;
    let url: URL;
    try {
      url = new URL(path, expectedOrigin);
    } catch {
      throw new Error("Admin API paths must be root-relative admin paths");
    }
    const rawPathname = path.split("?", 1)[0] ?? "";
    let hasUnsafeSegment: boolean;
    try {
      hasUnsafeSegment = rawPathname.split("/").some((segment) => {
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
      hasUnsafeSegment = true;
    }
    if (
      !path.startsWith(API_PREFIX) ||
      path.includes("#") ||
      url.origin !== expectedOrigin ||
      !url.pathname.startsWith(API_PREFIX) ||
      hasUnsafeSegment
    ) {
      throw new Error("Admin API paths must be root-relative admin paths");
    }
    const method = options.method ?? "GET";
    const headers = new Headers();
    for (const [name, value] of Object.entries(options.headers ?? {})) {
      const header = name.toLowerCase();
      if (header !== "x-admin-reauth-proof" && header !== "idempotency-key") {
        throw new Error("Unsupported Admin API header");
      }
      if (header === "idempotency-key" && !/^[A-Za-z0-9._:-]{1,128}$/.test(value)) {
        throw new Error("Invalid idempotency key");
      }
      headers.set(name, value);
    }
    if (options.json !== undefined) headers.set("content-type", "application/json");
    if (MUTATIONS.has(method)) {
      const csrf = readCsrfCookie(readCookies());
      if (csrf !== undefined) headers.set("x-csrf-token", csrf);
    }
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
      throw new AdminApiError(0, "NETWORK_ERROR", "Unable to reach the service.");
    }
    if (!response.ok) throw await responseError(response);
    if (response.status === 204) return undefined;
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new AdminApiError(
        response.status,
        "INVALID_RESPONSE",
        "The service returned an invalid response.",
      );
    }
    if (
      !record(payload) ||
      !record(payload["meta"]) ||
      !safeText(payload["meta"]["requestId"]) ||
      !("data" in payload)
    ) {
      throw new AdminApiError(
        response.status,
        "INVALID_RESPONSE",
        "The service returned an invalid response.",
      );
    }
    return payload["data"];
  }

  return {
    async request(path: string, options: RequestOptions = {}): Promise<unknown> {
      try {
        return await send(path, options);
      } catch (error) {
        if (
          !(error instanceof AdminApiError) ||
          error.status !== 401 ||
          !options.authenticated ||
          path.endsWith("/refresh")
        )
          throw error;
      }
      try {
        await send(`${API_PREFIX}auth/refresh`, { method: "POST" });
      } catch (error) {
        if (error instanceof AdminApiError && error.status === 401)
          window.dispatchEvent(new Event("admin:session-ended"));
        throw error;
      }
      try {
        return await send(path, options);
      } catch (error) {
        if (error instanceof AdminApiError && error.status === 401)
          window.dispatchEvent(new Event("admin:session-ended"));
        throw error;
      }
    },
  };
}

export const adminClient = createAdminApiClient();
