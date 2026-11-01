import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { withTransaction, type DatabaseTransaction, type QueryResultRow } from "@propfirm/database";
import { verify as verifyTotpToken } from "otplib";
import { setAdminAuditActor, recordAdminAuditEvent } from "../../../platform/audit/index.js";
import { RuntimeClients } from "../../../platform/infrastructure/runtime-clients.js";
import type { SessionPrincipal } from "../../../platform/security/auth-surface.js";
import {
  assertRateLimit,
  rateLimitFingerprint,
  RedisSecurityCoordinator,
  type SecurityCoordinator,
} from "../../../platform/security/redis-security.js";
import {
  constantTimeHashEqual,
  decodeRefreshCredential,
  decryptTotpSecret,
  encodeRefreshCredential,
  hashPassword,
  randomSecret,
  secretHash,
  SurfaceJwtService,
  verifyPassword,
} from "../shared/index.js";
import type {
  AdminLoginInput,
  AdminReauthInput,
  AdminReauthScope,
  AdminSecondFactorInput,
} from "./admin-auth.schemas.js";
import {
  assertSuperAdmin,
  authorizeAdminPermission,
  type AdminPermission,
} from "./admin-permissions.js";

interface AdminLoginRow extends QueryResultRow {
  readonly id: string;
  readonly password_hash: string;
  readonly status: string;
  readonly role: string;
  readonly token_version: string | bigint;
  readonly two_factor_enabled: boolean;
  readonly totp_secret_encrypted: string | null;
}

interface AdminSessionRow extends QueryResultRow {
  readonly id: string;
  readonly admin_id: string;
  readonly refresh_family_id: string;
  readonly refresh_secret_hash: string;
  readonly previous_refresh_secret_hash: string | null;
  readonly previous_refresh_rotated_at: Date | null;
  readonly previous_attempt_was_concurrent: boolean | null;
  readonly token_version: string | bigint;
  readonly expires_at: Date;
  readonly idle_expires_at: Date;
  readonly revoked_at: Date | null;
  readonly admin_status: string;
  readonly admin_role: string;
  readonly admin_token_version: string | bigint;
  readonly password_hash?: string;
  readonly totp_secret_encrypted?: string | null;
}

interface AdminPreauthState {
  readonly sub: string;
  readonly purpose: "ADMIN_2FA";
  readonly jti: string;
  readonly iat: number;
  readonly exp: number;
  readonly aud: string;
  readonly deviceId?: string;
}

interface AdminReauthProofState {
  readonly adminId: string;
  readonly sessionId: string;
  readonly scope: AdminReauthScope;
  readonly tokenVersion: string;
  readonly exp: number;
}

export class AdminAuthError extends Error {
  override readonly name = "AdminAuthError";

  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

function expiresAt(now: Date, seconds: number): Date {
  return new Date(now.getTime() + seconds * 1000);
}

function asBigInt(value: string | bigint): bigint {
  return typeof value === "bigint" ? value : BigInt(value);
}

function parsePreauth(value: string): AdminPreauthState {
  const parsed: unknown = JSON.parse(value);
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("sub" in parsed) ||
    typeof parsed.sub !== "string" ||
    !("purpose" in parsed) ||
    parsed.purpose !== "ADMIN_2FA" ||
    !("jti" in parsed) ||
    typeof parsed.jti !== "string" ||
    !("iat" in parsed) ||
    typeof parsed.iat !== "number" ||
    !("exp" in parsed) ||
    typeof parsed.exp !== "number" ||
    !("aud" in parsed) ||
    typeof parsed.aud !== "string"
  ) {
    throw new AdminAuthError("ADMIN_PREAUTH_INVALID", "Admin pre-authentication is invalid");
  }
  return parsed as AdminPreauthState;
}

async function adminSecurityEvent(
  transaction: Pick<DatabaseTransaction, "query">,
  input: {
    readonly adminId: string | null;
    readonly sessionId: string | null;
    readonly eventType: string;
    readonly success: boolean;
    readonly occurredAt: Date;
  },
): Promise<void> {
  await transaction.query(
    `INSERT INTO security_events
       (id,principal_type,principal_id,session_id,event_type,success,metadata,created_at)
     VALUES ($1,'ADMIN',$2,$3,$4,$5,'{}'::jsonb,$6)`,
    [
      randomUUID(),
      input.adminId,
      input.sessionId,
      input.eventType,
      input.success,
      input.occurredAt,
    ],
  );
}

@Injectable()
export class AdminAuthService {
  private readonly config = loadApiConfig();
  private readonly jwt = new SurfaceJwtService({
    secret: this.config.auth.admin.secret,
    issuer: this.config.auth.issuer,
    audience: this.config.auth.admin.audience,
    surface: "ADMIN",
    role: ["ADMIN", "SUPER_ADMIN"],
    accessTtlSeconds: this.config.auth.admin.accessTtlSeconds,
  });
  private readonly dummyHashPromise = hashPassword(
    "dummy-admin-password-never-valid",
    this.config.auth.argon2,
  );

  constructor(@Inject(RuntimeClients) private readonly clients: RuntimeClients) {}

  private async coordinator(): Promise<SecurityCoordinator> {
    await this.clients.connect();
    return new RedisSecurityCoordinator(this.clients.redis);
  }

  async rateLimit(namespace: string, ...identities: readonly string[]): Promise<void> {
    await assertRateLimit(
      await this.coordinator(),
      `admin:${namespace}`,
      rateLimitFingerprint(namespace, ...identities),
      this.config.auth.rateLimit.maxAttempts,
      this.config.auth.rateLimit.windowSeconds,
    );
  }

  async login(input: AdminLoginInput): Promise<
    Readonly<{
      adminId: string;
      preauthCredential: string;
      challengeExpiresAt: string;
      twoFactorRequired: true;
    }>
  > {
    const result = await this.clients.database.query<AdminLoginRow>(
      `SELECT identity.id,identity.status,identity.role,identity.token_version,
              identity.two_factor_enabled,identity.totp_secret_encrypted,credential.password_hash
         FROM admin_identities identity
         JOIN admin_credentials credential ON credential.admin_id=identity.id
        WHERE identity.email_normalized=$1`,
      [normalizeEmail(input.email)],
    );
    const admin = result.rows[0];
    const validPassword = await verifyPassword(
      admin?.password_hash ?? (await this.dummyHashPromise),
      input.password,
    ).catch(() => false);
    if (
      admin === undefined ||
      !validPassword ||
      admin.status !== "ACTIVE" ||
      (admin.role !== "ADMIN" && admin.role !== "SUPER_ADMIN") ||
      !admin.two_factor_enabled ||
      admin.totp_secret_encrypted === null
    ) {
      await adminSecurityEvent(this.clients.database, {
        adminId: admin?.id ?? null,
        sessionId: null,
        eventType: "ADMIN_PASSWORD_LOGIN_FAILED",
        success: false,
        occurredAt: new Date(),
      });
      throw new AdminAuthError("INVALID_CREDENTIALS", "Invalid email or password");
    }

    const nowSeconds = Math.floor(Date.now() / 1000);
    const state: AdminPreauthState = Object.freeze({
      sub: admin.id,
      purpose: "ADMIN_2FA",
      jti: randomUUID(),
      iat: nowSeconds,
      exp: nowSeconds + this.config.auth.admin.preauthTtlSeconds,
      aud: `${this.config.auth.admin.audience}-2fa`,
      ...(input.deviceId === undefined ? {} : { deviceId: input.deviceId }),
    });
    const credential = randomSecret();
    await (
      await this.coordinator()
    ).putOnce(
      `admin:preauth:${secretHash(credential)}`,
      JSON.stringify(state),
      this.config.auth.admin.preauthTtlSeconds,
    );
    await adminSecurityEvent(this.clients.database, {
      adminId: admin.id,
      sessionId: null,
      eventType: "ADMIN_PASSWORD_VERIFIED",
      success: true,
      occurredAt: new Date(),
    });
    return Object.freeze({
      adminId: admin.id,
      preauthCredential: credential,
      challengeExpiresAt: new Date(state.exp * 1000).toISOString(),
      twoFactorRequired: true as const,
    });
  }

  async verifySecondFactor(
    credential: string,
    input: AdminSecondFactorInput,
  ): Promise<Readonly<{ accessToken: string; refreshCredential: string; expiresIn: number }>> {
    return this.completePreauth(credential, input);
  }

  async completeLocalPasswordLogin(credential: string) {
    if (
      this.config.appEnv !== "local" ||
      this.config.nodeEnv !== "development" ||
      this.config.auth.admin.localPasswordOnlyAdminId === undefined
    ) {
      throw new AdminAuthError("ADMIN_SECOND_FACTOR_INVALID", "Second factor is invalid");
    }
    return this.completePreauth(credential, null);
  }

  private async completePreauth(
    credential: string,
    input: AdminSecondFactorInput | null,
  ): Promise<Readonly<{ accessToken: string; refreshCredential: string; expiresIn: number }>> {
    const serialized = await (
      await this.coordinator()
    ).consume(`admin:preauth:${secretHash(credential)}`);
    if (serialized === null)
      throw new AdminAuthError("ADMIN_PREAUTH_INVALID", "Admin pre-authentication is invalid");
    const state = parsePreauth(serialized);
    const now = new Date();
    if (
      state.exp <= Math.floor(now.getTime() / 1000) ||
      state.aud !== `${this.config.auth.admin.audience}-2fa`
    ) {
      throw new AdminAuthError("ADMIN_PREAUTH_INVALID", "Admin pre-authentication is invalid");
    }

    const sessionData = await withTransaction(this.clients.database.pool, async (transaction) => {
      const result = await transaction.query<AdminLoginRow>(
        `SELECT identity.id,identity.status,identity.role,identity.token_version,
                identity.two_factor_enabled,identity.totp_secret_encrypted,credential.password_hash
           FROM admin_identities identity
           JOIN admin_credentials credential ON credential.admin_id=identity.id
          WHERE identity.id=$1 FOR UPDATE OF identity`,
        [state.sub],
      );
      const admin = result.rows[0];
      if (
        admin === undefined ||
        admin.status !== "ACTIVE" ||
        (admin.role !== "ADMIN" && admin.role !== "SUPER_ADMIN") ||
        !admin.two_factor_enabled ||
        admin.totp_secret_encrypted === null
      ) {
        return { kind: "INVALID" } as const;
      }

      let valid = false;
      let usedRecoveryCode = false;
      if (input === null) {
        // Only a freshly password-verified, explicitly selected local demo identity qualifies.
        valid =
          this.config.appEnv === "local" &&
          this.config.nodeEnv === "development" &&
          admin.id === this.config.auth.admin.localPasswordOnlyAdminId;
      } else if (input.code !== undefined) {
        valid = await this.verifyTotp(admin.totp_secret_encrypted, input.code);
      } else if (input.recoveryCode !== undefined) {
        const consumed = await transaction.query(
          `UPDATE admin_totp_recovery_codes
              SET used_at=$3
            WHERE admin_id=$1 AND code_hash=$2 AND used_at IS NULL AND revoked_at IS NULL`,
          [admin.id, secretHash(input.recoveryCode), now],
        );
        valid = consumed.rowCount === 1;
        usedRecoveryCode = valid;
      }
      if (!valid) {
        await adminSecurityEvent(transaction, {
          adminId: admin.id,
          sessionId: null,
          eventType: "ADMIN_SECOND_FACTOR_FAILED",
          success: false,
          occurredAt: now,
        });
        return { kind: "INVALID" } as const;
      }

      const active = await transaction.query<{ id: string } & QueryResultRow>(
        `SELECT id FROM admin_sessions
          WHERE admin_id=$1 AND revoked_at IS NULL AND expires_at>$2 AND idle_expires_at>$2
          ORDER BY last_active_at ASC FOR UPDATE`,
        [admin.id, now],
      );
      const keepExisting = this.config.auth.admin.maxActiveSessions - 1;
      const revokeCount = Math.max(0, active.rows.length - keepExisting);
      const excess = active.rows.slice(0, revokeCount);
      for (const session of excess) {
        await transaction.query(
          `UPDATE admin_sessions SET revoked_at=$2,revoke_reason='SESSION_LIMIT',version=version+1
            WHERE id=$1 AND revoked_at IS NULL`,
          [session.id, now],
        );
      }

      const sessionId = randomUUID();
      const familyId = randomUUID();
      const refreshSecret = randomSecret();
      await transaction.query(
        `INSERT INTO admin_sessions
           (id,admin_id,device_id,refresh_family_id,refresh_secret_hash,rotation_counter,
            token_version,created_at,last_active_at,expires_at,idle_expires_at,version)
         VALUES ($1,$2,$3,$4,$5,0,$6,$7,$7,$8,$9,0)`,
        [
          sessionId,
          admin.id,
          state.deviceId ?? null,
          familyId,
          secretHash(refreshSecret),
          asBigInt(admin.token_version).toString(),
          now,
          expiresAt(now, this.config.auth.admin.sessionTtlSeconds),
          expiresAt(now, this.config.auth.admin.idleTtlSeconds),
        ],
      );
      await adminSecurityEvent(transaction, {
        adminId: admin.id,
        sessionId,
        eventType:
          input === null
            ? "ADMIN_LOCAL_PASSWORD_LOGIN"
            : usedRecoveryCode
              ? "ADMIN_RECOVERY_CODE_USED"
              : "ADMIN_TOTP_VERIFIED",
        success: true,
        occurredAt: now,
      });
      return { kind: "SUCCESS", admin, sessionId, refreshSecret } as const;
    });

    if (sessionData.kind !== "SUCCESS") {
      throw new AdminAuthError("ADMIN_SECOND_FACTOR_INVALID", "Second factor is invalid");
    }

    const tokenVersion = asBigInt(sessionData.admin.token_version);
    return Object.freeze({
      accessToken: await this.jwt.sign({
        subjectId: sessionData.admin.id,
        sessionId: sessionData.sessionId,
        tokenVersion,
        jwtId: randomUUID(),
        issuedAt: now,
        role: sessionData.admin.role as "ADMIN" | "SUPER_ADMIN",
      }),
      refreshCredential: encodeRefreshCredential(sessionData.sessionId, sessionData.refreshSecret),
      expiresIn: this.config.auth.admin.accessTtlSeconds,
    });
  }

  private async verifyTotp(encryptedSecret: string, token: string): Promise<boolean> {
    const secret = decryptTotpSecret(encryptedSecret, this.config.auth.admin.totpEncryptionKey);
    const drift = this.config.auth.admin.totpDriftSteps * this.config.auth.admin.totpPeriodSeconds;
    const result = await verifyTotpToken({
      secret,
      token,
      digits: 6,
      period: this.config.auth.admin.totpPeriodSeconds,
      epochTolerance: [drift, drift],
    });
    return result.valid;
  }

  async refresh(
    credential: string,
  ): Promise<Readonly<{ accessToken: string; refreshCredential: string; expiresIn: number }>> {
    const parsed = decodeRefreshCredential(credential);
    const nextSecret = randomSecret();
    const outcome = await withTransaction(this.clients.database.pool, async (transaction) => {
      const attemptClock = await transaction.query<{ attempt_started_at: string } & QueryResultRow>(
        "SELECT clock_timestamp()::text AS attempt_started_at",
        [],
      );
      const attemptStartedAt = attemptClock.rows[0]?.attempt_started_at;
      if (attemptStartedAt === undefined) return { kind: "INVALID" } as const;
      const result = await transaction.query<AdminSessionRow>(
        `SELECT session.*,identity.status AS admin_status,identity.role AS admin_role,
                identity.token_version AS admin_token_version,
                ($2::timestamptz <= session.previous_refresh_rotated_at)
                  AS previous_attempt_was_concurrent
           FROM admin_sessions session JOIN admin_identities identity ON identity.id=session.admin_id
          WHERE session.id=$1
          FOR UPDATE OF session`,
        [parsed.sessionId, attemptStartedAt],
      );
      const session = result.rows[0];
      if (session === undefined) return { kind: "INVALID" } as const;
      const databaseClock = await transaction.query<
        { database_now: Date; database_now_text: string } & QueryResultRow
      >(
        `SELECT database_now,database_now::text AS database_now_text
           FROM (SELECT clock_timestamp() AS database_now) clock`,
        [],
      );
      const databaseNow = databaseClock.rows[0];
      if (databaseNow === undefined) return { kind: "INVALID" } as const;
      const classification = constantTimeHashEqual(session.refresh_secret_hash, parsed.secret)
        ? "CURRENT"
        : session.previous_refresh_secret_hash !== null &&
            constantTimeHashEqual(session.previous_refresh_secret_hash, parsed.secret)
          ? "PREVIOUS"
          : "INVALID";
      if (classification === "INVALID") return { kind: "INVALID" } as const;
      if (!this.activeSession(session, databaseNow.database_now)) {
        return { kind: "INVALID" } as const;
      }
      if (classification === "PREVIOUS") {
        if (session.previous_attempt_was_concurrent === true) {
          return { kind: "STALE_CONCURRENT_PREVIOUS" } as const;
        }
        if (
          session.previous_refresh_rotated_at === null ||
          session.previous_attempt_was_concurrent === null
        ) {
          return { kind: "INVALID" } as const;
        }
        await transaction.query(
          `UPDATE admin_sessions SET revoked_at=COALESCE(revoked_at,$2),
                  revoke_reason='REFRESH_REUSE',version=version+1
            WHERE refresh_family_id=$1 AND revoked_at IS NULL`,
          [session.refresh_family_id, databaseNow.database_now_text],
        );
        await adminSecurityEvent(transaction, {
          adminId: session.admin_id,
          sessionId: session.id,
          eventType: "ADMIN_REFRESH_REUSE_DETECTED",
          success: false,
          occurredAt: databaseNow.database_now,
        });
        return { kind: "REUSE" } as const;
      }
      const rotated = await transaction.query(
        `UPDATE admin_sessions session
            SET previous_refresh_secret_hash=refresh_secret_hash,refresh_secret_hash=$2,
                previous_refresh_rotated_at=$3::timestamptz,
                rotation_counter=rotation_counter+1,last_refresh_at=$3::timestamptz,
                last_active_at=$3::timestamptz,idle_expires_at=$4,version=version+1
          WHERE session.id=$1
            AND session.refresh_secret_hash=$5
            AND session.previous_refresh_secret_hash IS NOT DISTINCT FROM $6
            AND session.revoked_at IS NULL
            AND session.expires_at>$3::timestamptz
            AND session.idle_expires_at>$3::timestamptz
            AND EXISTS (
              SELECT 1 FROM admin_identities identity
               WHERE identity.id=session.admin_id
                 AND identity.status='ACTIVE'
                 AND identity.role IN ('ADMIN','SUPER_ADMIN')
                 AND identity.token_version=session.token_version
            )`,
        [
          session.id,
          secretHash(nextSecret),
          databaseNow.database_now_text,
          expiresAt(databaseNow.database_now, this.config.auth.admin.idleTtlSeconds),
          session.refresh_secret_hash,
          session.previous_refresh_secret_hash,
        ],
      );
      if (rotated.rowCount !== 1) return { kind: "STALE" } as const;
      return { kind: "SUCCESS", session } as const;
    });
    if (outcome.kind !== "SUCCESS") {
      throw new AdminAuthError(
        outcome.kind === "REUSE" ? "ADMIN_REFRESH_REUSE_DETECTED" : "ADMIN_REFRESH_INVALID",
        "Admin refresh credential is invalid",
      );
    }
    const tokenVersion = asBigInt(outcome.session.admin_token_version);
    const issuedAt = new Date();
    return Object.freeze({
      accessToken: await this.jwt.sign({
        subjectId: outcome.session.admin_id,
        sessionId: outcome.session.id,
        tokenVersion,
        jwtId: randomUUID(),
        issuedAt,
        role: outcome.session.admin_role as "ADMIN" | "SUPER_ADMIN",
      }),
      refreshCredential: encodeRefreshCredential(outcome.session.id, nextSecret),
      expiresIn: this.config.auth.admin.accessTtlSeconds,
    });
  }

  private activeSession(session: AdminSessionRow, now: Date): boolean {
    return (
      session.revoked_at === null &&
      session.expires_at > now &&
      session.idle_expires_at > now &&
      session.admin_status === "ACTIVE" &&
      (session.admin_role === "ADMIN" || session.admin_role === "SUPER_ADMIN") &&
      asBigInt(session.token_version) === asBigInt(session.admin_token_version)
    );
  }

  async authenticate(accessToken: string): Promise<SessionPrincipal> {
    const principal = await this.jwt.verify(accessToken);
    const result = await this.clients.database.query<AdminSessionRow>(
      `SELECT session.*,identity.status AS admin_status,identity.role AS admin_role,
              identity.token_version AS admin_token_version
         FROM admin_sessions session JOIN admin_identities identity ON identity.id=session.admin_id
        WHERE session.id=$1 AND session.admin_id=$2`,
      [principal.sessionId, principal.subjectId],
    );
    const session = result.rows[0];
    const now = new Date();
    if (
      session === undefined ||
      !this.activeSession(session, now) ||
      principal.tokenVersion !== asBigInt(session.token_version) ||
      principal.tokenVersion !== asBigInt(session.admin_token_version) ||
      principal.role !== session.admin_role
    ) {
      throw new AdminAuthError("ADMIN_SESSION_INVALID", "Admin session is invalid");
    }
    await this.clients.database.query(
      `UPDATE admin_sessions SET last_active_at=$2,idle_expires_at=$3,version=version+1
        WHERE id=$1 AND revoked_at IS NULL`,
      [session.id, now, expiresAt(now, this.config.auth.admin.idleTtlSeconds)],
    );
    // O-02: the authenticated actor becomes the actor of the request's audit event.
    setAdminAuditActor(principal);
    return principal;
  }

  async logout(principal: SessionPrincipal): Promise<void> {
    await withTransaction(this.clients.database.pool, async (transaction) => {
      await transaction.query(
        `UPDATE admin_sessions SET revoked_at=COALESCE(revoked_at,CURRENT_TIMESTAMP),
                revoke_reason='LOGOUT',version=version+1
          WHERE id=$1 AND admin_id=$2`,
        [principal.sessionId, principal.subjectId],
      );
      await recordAdminAuditEvent(transaction, {
        targetId: principal.sessionId,
        after: { revoked: true, reason: "LOGOUT" },
      });
    });
  }

  async authorize(principal: SessionPrincipal, permission: AdminPermission): Promise<void> {
    await authorizeAdminPermission(this.clients.database, principal, permission);
  }

  authorizeSuperAdmin(principal: SessionPrincipal): void {
    assertSuperAdmin(principal);
  }

  async logoutAll(principal: SessionPrincipal): Promise<void> {
    const now = new Date();
    await withTransaction(this.clients.database.pool, async (transaction) => {
      await transaction.query(
        `UPDATE admin_identities SET token_version=token_version+1,updated_at=$2,version=version+1
          WHERE id=$1`,
        [principal.subjectId, now],
      );
      await transaction.query(
        `UPDATE admin_sessions SET revoked_at=COALESCE(revoked_at,$2),revoke_reason='LOGOUT_ALL',
                version=version+1 WHERE admin_id=$1 AND revoked_at IS NULL`,
        [principal.subjectId, now],
      );
      await adminSecurityEvent(transaction, {
        adminId: principal.subjectId,
        sessionId: principal.sessionId,
        eventType: "ADMIN_LOGOUT_ALL",
        success: true,
        occurredAt: now,
      });
    });
  }

  async listSessions(principal: SessionPrincipal): Promise<readonly Record<string, unknown>[]> {
    const result = await this.clients.database.query<QueryResultRow>(
      `SELECT id,device_id,user_agent,created_ip::text,last_ip::text,created_at,last_active_at,
              expires_at,idle_expires_at,revoked_at
         FROM admin_sessions WHERE admin_id=$1 ORDER BY last_active_at DESC`,
      [principal.subjectId],
    );
    return Object.freeze(result.rows.map((row) => Object.freeze({ ...row })));
  }

  async revokeSession(principal: SessionPrincipal, sessionId: string): Promise<void> {
    await withTransaction(this.clients.database.pool, async (transaction) => {
      const revoked = await transaction.query(
        `UPDATE admin_sessions SET revoked_at=COALESCE(revoked_at,CURRENT_TIMESTAMP),
                revoke_reason='ADMIN_REVOKED',version=version+1
          WHERE id=$1 AND admin_id=$2`,
        [sessionId, principal.subjectId],
      );
      await recordAdminAuditEvent(transaction, {
        targetId: sessionId,
        after: { revoked: (revoked.rowCount ?? 0) === 1, reason: "ADMIN_REVOKED" },
      });
    });
  }

  async reauthenticate(
    principal: SessionPrincipal,
    input: AdminReauthInput,
  ): Promise<Readonly<{ proof: string; scope: AdminReauthScope; expiresAt: string }>> {
    const result = await this.clients.database.query<AdminSessionRow>(
      `SELECT session.*,identity.status AS admin_status,identity.role AS admin_role,
              identity.token_version AS admin_token_version,credential.password_hash,
              identity.totp_secret_encrypted
         FROM admin_sessions session
         JOIN admin_identities identity ON identity.id=session.admin_id
         JOIN admin_credentials credential ON credential.admin_id=identity.id
        WHERE session.id=$1 AND session.admin_id=$2`,
      [principal.sessionId, principal.subjectId],
    );
    const session = result.rows[0];
    const now = new Date();
    if (
      session === undefined ||
      !this.activeSession(session, now) ||
      principal.tokenVersion !== asBigInt(session.admin_token_version) ||
      session.password_hash === undefined ||
      session.totp_secret_encrypted === undefined ||
      session.totp_secret_encrypted === null
    ) {
      throw new AdminAuthError("ADMIN_SESSION_INVALID", "Admin session is invalid");
    }
    const passwordValid = await verifyPassword(session.password_hash, input.password).catch(
      () => false,
    );
    const totpValid = passwordValid
      ? await this.verifyTotp(session.totp_secret_encrypted, input.totpCode)
      : false;
    if (!passwordValid || !totpValid) {
      throw new AdminAuthError("ADMIN_REAUTH_INVALID", "Admin re-authentication failed");
    }

    const proof = randomSecret();
    const expires = expiresAt(now, this.config.auth.admin.reauthTtlSeconds);
    const proofState: AdminReauthProofState = Object.freeze({
      adminId: principal.subjectId,
      sessionId: principal.sessionId,
      scope: input.scope,
      tokenVersion: principal.tokenVersion.toString(),
      exp: Math.floor(expires.getTime() / 1000),
    });
    await (
      await this.coordinator()
    ).putOnce(
      `admin:reauth:${secretHash(proof)}`,
      JSON.stringify(proofState),
      this.config.auth.admin.reauthTtlSeconds,
    );
    await this.clients.database.query(
      `INSERT INTO security_events
         (id,principal_type,principal_id,session_id,event_type,success,metadata,created_at)
       VALUES ($1,'ADMIN',$2,$3,'ADMIN_REAUTH_SUCCESS',true,$4::jsonb,$5)`,
      [
        randomUUID(),
        principal.subjectId,
        principal.sessionId,
        JSON.stringify({ scope: input.scope }),
        now,
      ],
    );
    return Object.freeze({ proof, scope: input.scope, expiresAt: expires.toISOString() });
  }

  async consumeReauthProof(
    proof: string,
    principal: SessionPrincipal,
    requiredScope: AdminReauthScope,
  ): Promise<void> {
    const serialized = await (
      await this.coordinator()
    ).consume(`admin:reauth:${secretHash(proof)}`);
    if (serialized === null)
      throw new AdminAuthError("ADMIN_REAUTH_PROOF_INVALID", "Re-authentication proof is invalid");
    const parsed = JSON.parse(serialized) as Partial<AdminReauthProofState>;
    if (
      parsed.adminId !== principal.subjectId ||
      parsed.sessionId !== principal.sessionId ||
      parsed.scope !== requiredScope ||
      parsed.tokenVersion !== principal.tokenVersion.toString() ||
      typeof parsed.exp !== "number" ||
      parsed.exp <= Math.floor(Date.now() / 1000)
    ) {
      throw new AdminAuthError("ADMIN_REAUTH_PROOF_INVALID", "Re-authentication proof is invalid");
    }
    const session = await this.clients.database.query<{ id: string } & QueryResultRow>(
      `SELECT session.id FROM admin_sessions session
         JOIN admin_identities identity ON identity.id=session.admin_id
        WHERE session.id=$1 AND session.admin_id=$2 AND session.revoked_at IS NULL
          AND session.expires_at>CURRENT_TIMESTAMP AND session.idle_expires_at>CURRENT_TIMESTAMP
          AND identity.status='ACTIVE' AND identity.role IN ('ADMIN','SUPER_ADMIN')
          AND identity.role=$4
          AND session.token_version=$3 AND identity.token_version=$3`,
      [principal.sessionId, principal.subjectId, principal.tokenVersion.toString(), principal.role],
    );
    if (session.rowCount !== 1)
      throw new AdminAuthError("ADMIN_REAUTH_PROOF_INVALID", "Re-authentication proof is invalid");
  }
}
