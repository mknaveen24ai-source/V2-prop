import { createHash, timingSafeEqual } from "node:crypto";

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

export function internalServiceAuthorization(secret: string): string {
  return `Bearer ${secret}`;
}

export function isInternalServiceAuthorized(
  authorization: string | undefined,
  expectedSecret: string,
): boolean {
  if (authorization === undefined || !authorization.startsWith("Bearer ")) return false;
  const candidate = authorization.slice("Bearer ".length);
  if (candidate.length === 0) return false;
  return timingSafeEqual(digest(candidate), digest(expectedSecret));
}
