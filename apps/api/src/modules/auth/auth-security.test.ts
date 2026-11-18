import { createCipheriv, randomBytes } from "node:crypto";
import type { DataKeyring } from "@propfirm/config/server";
import { decodeJwt } from "jose";
import { describe, expect, it } from "vitest";
import { ADMIN_REAUTH_SCOPES, adminReauthSchema } from "./admin/index.js";
import {
  constantTimeHashEqual,
  decryptTotpSecret,
  encodeRefreshCredential,
  encryptTotpSecret,
  hashPassword,
  randomSecret,
  secretHash,
  SurfaceJwtService,
  totpKeyId,
  verifyPassword,
} from "./shared/index.js";
import { registerSchema } from "./trader/index.js";

function totpRing(
  id: string,
  keyBase64: string,
  previous: readonly (readonly [string, string])[] = [],
): DataKeyring {
  return {
    current: { id, keyBase64 },
    previous: previous.map(([previousId, previousKey]) => ({
      id: previousId,
      keyBase64: previousKey,
    })),
  };
}

const HASH_PARAMETERS = Object.freeze({ memoryKiB: 19_456, timeCost: 2, parallelism: 1 });
const TRADER_DOMAIN = Object.freeze({
  secret: Buffer.from("trader-test-signing-secret-32-bytes!!").toString("base64"),
  issuer: "propfirm-test",
  audience: "propfirm-trader-test",
  surface: "TRADER" as const,
  role: "TRADER" as const,
  accessTtlSeconds: 300,
});
const ADMIN_DOMAIN = Object.freeze({
  secret: Buffer.from("admin-test-signing-secret-32-bytes!!!").toString("base64"),
  issuer: "propfirm-test",
  audience: "propfirm-admin-test",
  surface: "ADMIN" as const,
  role: "SUPER_ADMIN" as const,
  accessTtlSeconds: 300,
});
const SUPPORT_DOMAIN = Object.freeze({
  secret: Buffer.from("support-test-signing-secret-32-bytes!").toString("base64"),
  issuer: "propfirm-test",
  audience: "propfirm-support-test",
  surface: "SUPPORT" as const,
  role: "SUPPORT_AGENT" as const,
  accessTtlSeconds: 600,
});

describe("authentication security primitives", () => {
  it("stores passwords with Argon2id and verifies without plaintext persistence", async () => {
    const hash = await hashPassword("correct horse battery staple", HASH_PARAMETERS);

    expect(hash).toMatch(/^\$argon2id\$/);
    expect(hash).not.toContain("correct horse battery staple");
    await expect(verifyPassword(hash, "correct horse battery staple")).resolves.toBe(true);
    await expect(verifyPassword(hash, "wrong password")).resolves.toBe(false);
  });

  it("uses at least 256-bit opaque secrets and constant-time hash comparison", () => {
    const secret = randomSecret();
    const hash = secretHash(secret);

    expect(Buffer.from(secret, "base64url")).toHaveLength(32);
    expect(hash).toHaveLength(64);
    expect(hash).not.toContain(secret);
    expect(constantTimeHashEqual(hash, secret)).toBe(true);
    expect(constantTimeHashEqual(hash, randomSecret())).toBe(false);
    expect(encodeRefreshCredential("session-id", secret)).toBe(`session-id.${secret}`);
  });

  it("encrypts recoverable TOTP secrets with authenticated encryption", () => {
    const keyring = totpRing("k1", Buffer.alloc(32, 7).toString("base64"));
    const secret = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
    const encrypted = encryptTotpSecret(secret, keyring);

    expect(encrypted).not.toContain(secret);
    expect(decryptTotpSecret(encrypted, keyring)).toBe(secret);
    expect(() => decryptTotpSecret(`${encrypted}corrupt`, keyring)).toThrow();
  });

  it("S-10: refuses a TOTP ciphertext whose GCM tag is truncated", () => {
    const keyring = totpRing("k1", Buffer.alloc(32, 7).toString("base64"));
    const [nonce, tag, body] = encryptTotpSecret("JBSWY3DPEHPK3PXP", keyring).split(".") as [
      string,
      string,
      string,
    ];
    for (const length of [4, 8, 12, 15]) {
      const truncated = Buffer.from(tag, "base64url").subarray(0, length).toString("base64url");
      expect(() => decryptTotpSecret(`${nonce}.${truncated}.${body}`, keyring)).toThrow(
        "TOTP_SECRET_INVALID",
      );
    }
  });

  describe("S-15 admin TOTP key ring", () => {
    const secret = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
    const oldKey = randomBytes(32).toString("base64");
    const newKey = randomBytes(32).toString("base64");

    /** Today's stored form, built without the helpers: base64url `nonce.tag.ciphertext`. */
    function legacyValue(plaintext: string, base64Key: string): string {
      const nonce = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", Buffer.from(base64Key, "base64"), nonce, {
        authTagLength: 16,
      });
      const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
      return [nonce, cipher.getAuthTag(), body].map((part) => part.toString("base64url")).join(".");
    }

    it("writes v1:<current id>: values that the same ring reads", () => {
      const ring = totpRing("k2", newKey);
      const stored = encryptTotpSecret(secret, ring);
      expect(stored).toMatch(/^v1:k2:[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
      expect(stored).not.toContain(secret);
      expect(decryptTotpSecret(stored, ring)).toBe(secret);
      expect(totpKeyId(stored)).toBe("k2");
    });

    it("reads a legacy value with the current key or with a previous key after rotation", () => {
      const legacy = legacyValue(secret, oldKey);
      expect(totpKeyId(legacy)).toBeNull();
      expect(decryptTotpSecret(legacy, totpRing("k1", oldKey))).toBe(secret);
      expect(decryptTotpSecret(legacy, totpRing("k2", newKey, [["k1", oldKey]]))).toBe(secret);
      expect(() => decryptTotpSecret(legacy, totpRing("k2", newKey))).toThrow(
        "TOTP_SECRET_INVALID",
      );
    });

    it("refuses a value whose key id is not in the ring, including a removed key", () => {
      const underK9 = encryptTotpSecret(secret, totpRing("k9", randomBytes(32).toString("base64")));
      expect(() => decryptTotpSecret(underK9, totpRing("k2", newKey, [["k1", oldKey]]))).toThrow(
        "TOTP_KEY_UNKNOWN",
      );
      const underK1 = encryptTotpSecret(secret, totpRing("k1", oldKey));
      expect(decryptTotpSecret(underK1, totpRing("k2", newKey, [["k1", oldKey]]))).toBe(secret);
      expect(() => decryptTotpSecret(underK1, totpRing("k2", newKey))).toThrow("TOTP_KEY_UNKNOWN");
    });

    it("S-10: refuses a truncated tag on a prefixed value", () => {
      const ring = totpRing("k2", newKey);
      const [nonce, tag, body] = encryptTotpSecret(secret, ring).split(".") as [
        string,
        string,
        string,
      ];
      const truncated = Buffer.from(tag, "base64url").subarray(0, 12).toString("base64url");
      expect(nonce.startsWith("v1:k2:")).toBe(true);
      expect(() => decryptTotpSecret(`${nonce}.${truncated}.${body}`, ring)).toThrow(
        "TOTP_SECRET_INVALID",
      );
    });

    it("refuses other key material under the same key id and a malformed key", () => {
      const stored = encryptTotpSecret(secret, totpRing("k2", newKey));
      expect(() => decryptTotpSecret(stored, totpRing("k2", oldKey))).toThrow(
        "TOTP_SECRET_INVALID",
      );
      const shortKey = totpRing("k2", Buffer.alloc(31, 9).toString("base64"));
      expect(() => encryptTotpSecret(secret, shortKey)).toThrow("TOTP_ENCRYPTION_KEY_INVALID");
      expect(() => decryptTotpSecret(stored, shortKey)).toThrow("TOTP_ENCRYPTION_KEY_INVALID");
    });
  });

  it("issues all required Trader claims and enforces issuer, audience, and surface", async () => {
    const trader = new SurfaceJwtService(TRADER_DOMAIN);
    const token = await trader.sign({
      subjectId: "20000000-0000-4000-8000-000000000001",
      sessionId: "20000000-0000-4000-8000-000000000002",
      tokenVersion: 3n,
      jwtId: "20000000-0000-4000-8000-000000000003",
    });
    const claims = decodeJwt(token);

    expect(claims).toMatchObject({
      iss: TRADER_DOMAIN.issuer,
      aud: TRADER_DOMAIN.audience,
      sub: "20000000-0000-4000-8000-000000000001",
      jti: "20000000-0000-4000-8000-000000000003",
      sid: "20000000-0000-4000-8000-000000000002",
      surface: "TRADER",
      role: "TRADER",
      tokenVersion: "3",
    });
    expect(claims.iat).toEqual(expect.any(Number));
    expect(claims.exp).toEqual(expect.any(Number));
    await expect(trader.verify(token)).resolves.toMatchObject({ surface: "TRADER" });
    await expect(new SurfaceJwtService(ADMIN_DOMAIN).verify(token)).rejects.toThrow();
    await expect(
      new SurfaceJwtService({ ...TRADER_DOMAIN, issuer: "wrong-issuer" }).verify(token),
    ).rejects.toThrow();
    await expect(
      new SurfaceJwtService({ ...TRADER_DOMAIN, audience: "wrong-audience" }).verify(token),
    ).rejects.toThrow();
  });

  it("enforces password confirmation, required registration consents, and strict bodies", () => {
    const valid = {
      firstName: "Ada",
      lastName: "Lovelace",
      email: "Ada@example.test",
      country: "gb",
      password: "a-strong-password",
      passwordConfirmation: "a-strong-password",
      acceptTerms: true,
      acceptPrivacy: true,
      acceptRiskDisclosure: true,
      acceptMarketing: false,
    } as const;

    expect(registerSchema.safeParse(valid).success).toBe(true);
    expect(
      registerSchema.safeParse({ ...valid, passwordConfirmation: "different-password" }).success,
    ).toBe(false);
    expect(registerSchema.safeParse({ ...valid, acceptTerms: false }).success).toBe(false);
    expect(registerSchema.safeParse({ ...valid, unexpected: true }).success).toBe(false);
  });

  it("issues a Support-only audience, surface, and role", async () => {
    const support = new SurfaceJwtService(SUPPORT_DOMAIN);
    const token = await support.sign({
      subjectId: "40000000-0000-4000-8000-000000000001",
      sessionId: "40000000-0000-4000-8000-000000000002",
      tokenVersion: 2n,
      jwtId: "40000000-0000-4000-8000-000000000003",
    });

    expect(decodeJwt(token)).toMatchObject({
      aud: SUPPORT_DOMAIN.audience,
      surface: "SUPPORT",
      role: "SUPPORT_AGENT",
      tokenVersion: "2",
    });
    await expect(support.verify(token)).resolves.toMatchObject({
      surface: "SUPPORT",
      role: "SUPPORT_AGENT",
    });
    await expect(new SurfaceJwtService(TRADER_DOMAIN).verify(token)).rejects.toThrow();
    await expect(new SurfaceJwtService(ADMIN_DOMAIN).verify(token)).rejects.toThrow();
  });

  it("binds an Admin token to one allowlisted database role", async () => {
    const admin = new SurfaceJwtService({ ...ADMIN_DOMAIN, role: ["ADMIN", "SUPER_ADMIN"] });
    const token = await admin.sign({
      subjectId: "50000000-0000-4000-8000-000000000001",
      sessionId: "50000000-0000-4000-8000-000000000002",
      tokenVersion: 1n,
      jwtId: "50000000-0000-4000-8000-000000000003",
      role: "ADMIN",
    });

    await expect(admin.verify(token)).resolves.toMatchObject({
      surface: "ADMIN",
      role: "ADMIN",
    });
    await expect(
      admin.sign({
        subjectId: "50000000-0000-4000-8000-000000000001",
        sessionId: "50000000-0000-4000-8000-000000000002",
        tokenVersion: 1n,
        jwtId: "50000000-0000-4000-8000-000000000004",
        role: "SUPPORT_AGENT",
      }),
    ).rejects.toThrow("JWT_ROLE_INVALID");
  });

  it("accepts only the explicit Admin reauth scope allowlist", () => {
    expect(ADMIN_REAUTH_SCOPES).toContain("PAYOUT_PROVIDER_SEND");
    expect(
      adminReauthSchema.safeParse({
        password: "admin-password",
        totpCode: "123456",
        scope: "PAYOUT_PROVIDER_SEND",
      }).success,
    ).toBe(true);
    expect(
      adminReauthSchema.safeParse({
        password: "admin-password",
        totpCode: "123456",
        scope: "ARBITRARY_CLIENT_SCOPE",
      }).success,
    ).toBe(false);
  });
});
