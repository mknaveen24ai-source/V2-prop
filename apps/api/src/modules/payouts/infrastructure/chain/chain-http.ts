import { ChainSourceError, type ChainEndpoint, type ChainHttpOptions } from "./chain-types.js";

const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

export interface ChainHttpResponse {
  readonly status: number;
  readonly text: string;
}

/** One bounded request: timeout, size limit, no redirects followed to another host. */
export async function chainRequest(
  options: ChainHttpOptions,
  url: string,
  init: Readonly<{ method: "GET" | "POST"; headers?: Record<string, string>; body?: string }>,
): Promise<ChainHttpResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMilliseconds);
  try {
    const response = await options.fetchImplementation(url, {
      method: init.method,
      headers: { accept: "application/json", ...init.headers },
      ...(init.body === undefined ? {} : { body: init.body }),
      redirect: "error",
      signal: controller.signal,
    });
    const declared = Number(response.headers.get("content-length") ?? "0");
    if (declared > MAX_RESPONSE_BYTES)
      throw new ChainSourceError("MALFORMED", "response too large");
    const text = await response.text();
    if (text.length > MAX_RESPONSE_BYTES)
      throw new ChainSourceError("MALFORMED", "response too large");
    return { status: response.status, text };
  } catch (error: unknown) {
    if (error instanceof ChainSourceError) throw error;
    if (error instanceof Error && error.name === "AbortError")
      throw new ChainSourceError("TIMEOUT", "request timed out");
    throw new ChainSourceError("NETWORK", error instanceof Error ? error.name : "request failed");
  } finally {
    clearTimeout(timer);
  }
}

export function parseJsonBody(response: ChainHttpResponse): unknown {
  try {
    return JSON.parse(response.text) as unknown;
  } catch {
    throw new ChainSourceError("MALFORMED", "body is not JSON");
  }
}

export function requireOk(response: ChainHttpResponse): ChainHttpResponse {
  if (response.status < 200 || response.status > 299)
    throw new ChainSourceError("HTTP_STATUS", String(response.status));
  return response;
}

export function bearerHeaders(endpoint: ChainEndpoint): Record<string, string> {
  return endpoint.apiKey === null ? {} : { authorization: `Bearer ${endpoint.apiKey}` };
}

export function sourceHost(endpoint: ChainEndpoint): string {
  try {
    return new URL(endpoint.baseUrl).host;
  } catch {
    return "invalid-url";
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
