import { timingSafeEqual } from "node:crypto";

export class BrowserSecurityError extends Error {
  override readonly name = "BrowserSecurityError";

  constructor(readonly code: "ORIGIN_NOT_ALLOWED" | "CSRF_VALIDATION_FAILED") {
    super(
      code === "ORIGIN_NOT_ALLOWED" ? "Request origin is not allowed" : "CSRF validation failed",
    );
  }
}

export function assertAllowedOrigin(
  origin: string | undefined,
  allowedOrigins: readonly string[],
): void {
  if (origin === undefined || !allowedOrigins.includes(origin)) {
    throw new BrowserSecurityError("ORIGIN_NOT_ALLOWED");
  }
}

function equalSecret(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

export function assertCsrf(input: {
  readonly origin: string | undefined;
  readonly allowedOrigins: readonly string[];
  readonly cookieToken: string | undefined;
  readonly headerToken: string | undefined;
}): void {
  assertAllowedOrigin(input.origin, input.allowedOrigins);
  if (
    input.cookieToken === undefined ||
    input.headerToken === undefined ||
    input.cookieToken.length < 32 ||
    !equalSecret(input.cookieToken, input.headerToken)
  ) {
    throw new BrowserSecurityError("CSRF_VALIDATION_FAILED");
  }
}

export function credentialedCorsOrigin(
  origin: string | undefined,
  allowedOrigins: readonly string[],
): boolean {
  return origin === undefined || allowedOrigins.includes(origin);
}
