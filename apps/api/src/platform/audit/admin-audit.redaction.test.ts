import { describe, expect, it } from "vitest";
import { REDACTED, isSecretKey, redactForAudit } from "./admin-audit.redaction.js";

describe("admin audit redaction", () => {
  it.each([
    "password",
    "newPassword",
    "current_password",
    "passwordConfirmation",
    "totpCode",
    "totp_secret",
    "otp",
    "recoveryCodes",
    "reauthProof",
    "x-admin-reauth-proof",
    "accessToken",
    "refresh_token",
    "csrfToken",
    "cookie",
    "authorization",
    "Authorization",
    "apiKey",
    "twoFactorCode",
    "verificationCode",
    "webhookSecret",
  ])("treats %s as a secret", (key) => {
    expect(isSecretKey(key)).toBe(true);
  });

  it.each([
    "reason",
    "status",
    "footprint",
    "authorId",
    "reasonCode",
    "documentSha256",
    "idempotencyKey",
    "tokenomics".slice(0, 0) + "action",
    "balance",
  ])("keeps %s", (key) => {
    expect(isSecretKey(key)).toBe(false);
  });

  it("replaces secret values at any depth and in arrays, and keeps the rest", () => {
    expect(
      redactForAudit({
        reason: "Review",
        password: "hunter2",
        nested: [{ accessToken: "jwt", amount: "10.00000000" }],
        deep: { a: { b: { reauthProof: "p" } } },
      }),
    ).toEqual({
      reason: "Review",
      password: REDACTED,
      nested: [{ accessToken: REDACTED, amount: "10.00000000" }],
      deep: { a: { b: { reauthProof: REDACTED } } },
    });
  });

  it("returns null for absent values, serializes bigint and dates, and survives cycles", () => {
    expect(redactForAudit(undefined)).toBeNull();
    expect(redactForAudit(null)).toBeNull();
    const cyclic: Record<string, unknown> = { id: 1n, at: new Date("2026-10-24T00:00:00.000Z") };
    cyclic["self"] = cyclic;
    expect(redactForAudit(cyclic)).toEqual({
      id: "1",
      at: "2026-10-24T00:00:00.000Z",
      self: "[TRUNCATED]",
    });
  });

  it("bounds the stored size instead of storing an unbounded document", () => {
    const big = Object.fromEntries(
      Array.from({ length: 200 }, (_, index) => [`k${index}`, "x".repeat(1_000)]),
    );
    expect(redactForAudit(big)).toMatchObject({ truncated: true });
  });
});
