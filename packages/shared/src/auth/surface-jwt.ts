import { SignJWT, jwtVerify } from "jose";

export type AuthSurface = "TRADER" | "ADMIN" | "SUPPORT";
export type AuthRole = "TRADER" | "ADMIN" | "SUPER_ADMIN" | "SUPPORT_AGENT";

export interface SessionPrincipal {
  readonly subjectId: string;
  readonly sessionId: string;
  readonly surface: AuthSurface;
  readonly role: AuthRole;
  readonly tokenVersion: bigint;
}

export interface JwtTrustDomain {
  readonly secret: string;
  readonly issuer: string;
  readonly audience: string;
  readonly surface: AuthSurface;
  readonly role: AuthRole | readonly AuthRole[];
  readonly accessTtlSeconds: number;
}

/** Shared signing and verification contract for API-issued surface JWTs. */
export class SurfaceJwtService {
  readonly #key: Uint8Array;

  constructor(private readonly domain: JwtTrustDomain) {
    this.#key = Buffer.from(domain.secret, "base64");
  }

  async sign(input: {
    readonly subjectId: string;
    readonly sessionId: string;
    readonly tokenVersion: bigint;
    readonly jwtId: string;
    readonly issuedAt?: Date;
    readonly role?: AuthRole;
  }): Promise<string> {
    const issuedAt = Math.floor((input.issuedAt ?? new Date()).getTime() / 1000);
    const allowedRoles: readonly AuthRole[] =
      typeof this.domain.role === "string" ? [this.domain.role] : this.domain.role;
    const role = input.role ?? (allowedRoles.length === 1 ? allowedRoles[0] : undefined);
    if (role === undefined || !allowedRoles.includes(role)) throw new Error("JWT_ROLE_INVALID");
    return new SignJWT({
      sid: input.sessionId,
      surface: this.domain.surface,
      role,
      tokenVersion: input.tokenVersion.toString(),
    })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setIssuer(this.domain.issuer)
      .setAudience(this.domain.audience)
      .setSubject(input.subjectId)
      .setJti(input.jwtId)
      .setIssuedAt(issuedAt)
      .setExpirationTime(issuedAt + this.domain.accessTtlSeconds)
      .sign(this.#key);
  }

  async verify(token: string): Promise<SessionPrincipal> {
    const result = await jwtVerify(token, this.#key, {
      algorithms: ["HS256"],
      issuer: this.domain.issuer,
      audience: this.domain.audience,
      requiredClaims: ["sub", "jti", "iat", "exp", "sid", "surface", "role", "tokenVersion"],
    });
    const payload = result.payload;
    if (
      payload.sub === undefined ||
      typeof payload["sid"] !== "string" ||
      payload["surface"] !== this.domain.surface ||
      typeof payload["role"] !== "string" ||
      typeof payload["tokenVersion"] !== "string"
    ) {
      throw new Error("JWT_CLAIMS_INVALID");
    }
    const allowedRoles: readonly AuthRole[] =
      typeof this.domain.role === "string" ? [this.domain.role] : this.domain.role;
    if (!allowedRoles.includes(payload["role"] as AuthRole)) throw new Error("JWT_CLAIMS_INVALID");
    let tokenVersion: bigint;
    try {
      tokenVersion = BigInt(payload["tokenVersion"]);
    } catch {
      throw new Error("JWT_CLAIMS_INVALID");
    }
    if (tokenVersion < 1n) throw new Error("JWT_CLAIMS_INVALID");
    return Object.freeze({
      subjectId: payload.sub,
      sessionId: payload["sid"],
      surface: this.domain.surface,
      role: payload["role"] as AuthRole,
      tokenVersion,
    });
  }
}
