import { randomSecret } from "./auth-crypto.js";

export interface BrowserRequest {
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly ip?: string;
}

export interface BrowserResponse {
  cookie(name: string, value: string, options: Readonly<Record<string, unknown>>): void;
  clearCookie(name: string, options: Readonly<Record<string, unknown>>): void;
}

export function parseCookies(
  header: string | string[] | undefined,
): Readonly<Record<string, string>> {
  if (typeof header !== "string") return Object.freeze({});
  const cookies: Record<string, string> = {};
  for (const item of header.split(";")) {
    const separator = item.indexOf("=");
    if (separator < 1) continue;
    const name = item.slice(0, separator).trim();
    const value = item.slice(separator + 1).trim();
    if (name.length > 0) cookies[name] = decodeURIComponent(value);
  }
  return Object.freeze(cookies);
}

export function headerValue(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" ? value : value?.[0];
}

export function issueCsrf(
  response: BrowserResponse,
  cookieName: string,
  secure: boolean,
  maxAgeSeconds: number = 2_592_000,
): string {
  const token = randomSecret();
  response.cookie(cookieName, token, {
    secure,
    httpOnly: false,
    sameSite: "strict",
    path: "/",
    maxAge: maxAgeSeconds * 1000,
  });
  return token;
}

export function clearCsrf(response: BrowserResponse, cookieName: string, secure: boolean): void {
  response.clearCookie(cookieName, {
    secure,
    httpOnly: false,
    sameSite: "strict",
    path: "/",
  });
}

export function cookieOptions(
  secure: boolean,
  maxAgeSeconds: number,
): Readonly<Record<string, unknown>> {
  return Object.freeze({
    secure,
    httpOnly: true,
    sameSite: "strict",
    path: "/api/v1",
    maxAge: maxAgeSeconds * 1000,
  });
}
