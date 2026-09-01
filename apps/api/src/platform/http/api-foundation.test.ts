import { BadRequestException } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { publicException } from "./api-error.filter.js";
import { authoritativeRequestId } from "./request-id.js";
import { ZodValidationPipe } from "./zod-validation.pipe.js";
import { assertSurface } from "../security/auth-surface.js";
import { assertCsrf, credentialedCorsOrigin } from "../security/origin-csrf.js";

describe("API foundation", () => {
  it("reuses only validated request IDs", () => {
    expect(authoritativeRequestId("request_1234567890abcdef")).toBe("request_1234567890abcdef");
    expect(authoritativeRequestId("bad id")).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("uses Zod at the external boundary", () => {
    const pipe = new ZodValidationPipe(
      z.object({ quantity: z.number().int().positive() }).strict(),
    );
    expect(pipe.transform({ quantity: 1 })).toEqual({ quantity: 1 });
    expect(() => pipe.transform({ quantity: 0 })).toThrow(BadRequestException);
  });

  it("maps unknown errors without leaking internals", () => {
    expect(publicException(new Error("password=secret SQL constraint_xyz"))).toEqual({
      status: 500,
      code: "INTERNAL_ERROR",
      message: "An unexpected error occurred",
    });
  });

  it("allows credentialed CORS only for the explicit allowlist", () => {
    expect(credentialedCorsOrigin("https://trader.example", ["https://trader.example"])).toBe(true);
    expect(credentialedCorsOrigin("https://evil.example", ["https://trader.example"])).toBe(false);
  });

  it("requires matching CSRF proof and allowed Origin", () => {
    const token = "a".repeat(32);
    expect(() =>
      assertCsrf({
        origin: "https://trader.example",
        allowedOrigins: ["https://trader.example"],
        cookieToken: token,
        headerToken: token,
      }),
    ).not.toThrow();
    expect(() =>
      assertCsrf({
        origin: "https://evil.example",
        allowedOrigins: ["https://trader.example"],
        cookieToken: token,
        headerToken: token,
      }),
    ).toThrow();
  });

  it("denies cross-surface credentials", () => {
    const trader = {
      subjectId: "user",
      sessionId: "session",
      surface: "TRADER",
      role: "TRADER",
      tokenVersion: 1n,
    } as const;
    expect(() => assertSurface(trader, "TRADER", "TRADER")).not.toThrow();
    expect(() => assertSurface(trader, "ADMIN", "SUPER_ADMIN")).toThrow();
  });
});
