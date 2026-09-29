import type { ArgumentsHost } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { ApiErrorFilter, publicException } from "./api-error.filter.js";

function coded(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

describe("API error sanitization", () => {
  it.each([
    [
      coded("PAYOUT_ACTIVE_EXISTS", "This account already has an active payout"),
      409,
      "PAYOUT_ACTIVE_EXISTS",
      "This account already has an active payout",
    ],
    [
      coded("UNKNOWN_UPPERCASE_CODE", "internal topology at db.internal:5432"),
      500,
      "INTERNAL_ERROR",
      "An unexpected error occurred",
    ],
    [
      coded("ECONNREFUSED", "connect ECONNREFUSED 127.0.0.1:5432"),
      503,
      "DEPENDENCY_UNAVAILABLE",
      "A required dependency is unavailable",
    ],
    [
      coded("ENOTFOUND", "getaddrinfo ENOTFOUND redis.internal"),
      503,
      "DEPENDENCY_UNAVAILABLE",
      "A required dependency is unavailable",
    ],
    [
      coded("ETIMEDOUT", "connect ETIMEDOUT 10.0.0.8:443"),
      504,
      "DEPENDENCY_TIMEOUT",
      "A required dependency timed out",
    ],
    [
      new Error("filesystem /srv/private/secrets.txt"),
      500,
      "INTERNAL_ERROR",
      "An unexpected error occurred",
    ],
  ] as const)("maps and sanitizes %#", (error, status, code, message) => {
    const result = publicException(error);
    expect(result).toEqual({ status, code, message });
    expect(JSON.stringify(result)).not.toMatch(
      /127\.0\.0\.1|5432|redis\.internal|10\.0\.0\.8|\/srv\/private/,
    );
  });

  it("preserves the request ID in the public error envelope", () => {
    const status = vi.fn().mockReturnThis();
    const json = vi.fn();
    const host = {
      switchToHttp: () => ({
        getRequest: () => ({ requestId: "request_safe_123456" }),
        getResponse: () => ({ status, json }),
      }),
    } as unknown as ArgumentsHost;

    new ApiErrorFilter().catch(coded("ECONNREFUSED", "connect ECONNREFUSED 127.0.0.1:5432"), host);

    expect(status).toHaveBeenCalledWith(503);
    expect(json).toHaveBeenCalledWith({
      error: {
        code: "DEPENDENCY_UNAVAILABLE",
        message: "A required dependency is unavailable",
      },
      meta: { requestId: "request_safe_123456" },
    });
  });
});
