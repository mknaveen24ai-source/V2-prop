import { randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { Inject, Injectable, Optional } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import {
  allocateDisplayNumber,
  withTransaction,
  type DatabaseTransaction,
  type QueryResultRow,
} from "@propfirm/database";
import { RuntimeClients } from "../../../platform/infrastructure/runtime-clients.js";
import type { SessionPrincipal } from "../../../platform/security/auth-surface.js";
import { RealtimeRevocationService } from "../../../platform/security/realtime-revocation.service.js";
import {
  assertRateLimit,
  rateLimitFingerprint,
  RedisSecurityCoordinator,
  SecurityCoordinationUnavailableError,
} from "../../../platform/security/redis-security.js";
import {
  AUTH_TOKEN_DELIVERY,
  constantTimeHashEqual,
  decodeRefreshCredential,
  encodeRefreshCredential,
  hashPassword,
  randomSecret,
  secretHash,
  SurfaceJwtService,
  verifyPassword,
  type AuthTokenDeliveryPort,
} from "../shared/index.js";
import {
  GEO_IP_RESOLVER,
  NoneGeoIpResolver,
  assertCountriesAllowed,
  type GeoIpResolver,
} from "../../compliance/domain/index.js";
import { REQUIRED_ACCEPTANCE_TYPES } from "../../policies/domain/index.js";
import { recordCurrentAcceptances } from "../../policies/infrastructure/policy-store.js";
import { lazyProfileNameCodec } from "../../users/application/profile-name.js";
import type { LoginInput, RegisterInput, ResetPasswordInput } from "./trader-auth.schemas.js";

// S-11: existing-account notices are throttled per account and never sent once stale.
const REGISTRATION_NOTICE_INTERVAL_MS = 60 * 60 * 1_000;
const REGISTRATION_NOTICE_TTL_MS = 24 * 60 * 60 * 1_000;

interface LoginRow extends QueryResultRow {
  readonly id: string;
  readonly password_hash: string;
  readonly status: string;
  readonly token_version: string | bigint;
  readonly email_verified_at: Date | null;
}

interface TraderSessionRow extends QueryResultRow {
  readonly id: string;
  readonly user_id: string;
  readonly refresh_family_id: string;
  readonly refresh_secret_hash: string;
  readonly previous_refresh_secret_hash: string | null;
  readonly previous_refresh_rotated_at: Date | null;
  readonly previous_attempt_was_concurrent: boolean | null;
  readonly rotation_counter: string | bigint;
  readonly token_version: string | bigint;
  readonly expires_at: Date;
  readonly idle_expires_at: Date | null;
  readonly revoked_at: Date | null;
  readonly version: string | bigint;
  readonly user_status: string;
  readonly user_token_version: string | bigint;
}

export class TraderAuthError extends Error {
  override readonly name = "TraderAuthError";

  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

function expiresAt(now: Date, seconds: number): Date {
  return new Date(now.getTime() + seconds * 1000);
}

function asBigInt(value: string | bigint): bigint {
  return typeof value === "bigint" ? value : BigInt(value);
}

function canonicalClientIp(value: string | undefined): string {
  if (value === undefined || isIP(value) === 0 || value.includes("%")) {
    throw new SecurityCoordinationUnavailableError("Trusted client IP is unavailable");
  }
  if (isIP(value) === 4) return value;
  const normalized = new URL(`http://[${value}]/`).hostname.slice(1, -1);
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(normalized);
  if (mapped !== null) {
    const high = parseInt(mapped[1]!, 16);
    const low = parseInt(mapped[2]!, 16);
    return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
  }
  return normalized;
}

async function acceptedRecoveryResponse(startedAt: number): Promise<Readonly<{ accepted: true }>> {
  const remaining = 300 - (performance.now() - startedAt);
  if (remaining > 0) await new Promise<void>((resolve) => setTimeout(resolve, remaining));
  return Object.freeze({ accepted: true });
}

/** Login network context; F-01 identity linkage reads it from sessions and successful events (D-37). */
type LoginContext = Readonly<{ ip?: string | undefined; userAgent?: string | undefined }>;

function loginIp(value: string | undefined): string | null {
  return value !== undefined && isIP(value) !== 0 && !value.includes("%")
    ? canonicalClientIp(value)
    : null;
}

function loginUserAgent(value: string | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed.length === 0 ? null : trimmed.slice(0, 512);
}

async function securityEvent(
  transaction: Pick<DatabaseTransaction, "query">,
  input: {
    readonly userId: string | null;
    readonly sessionId: string | null;
    readonly eventType: string;
    readonly success: boolean;
    readonly occurredAt: Date;
    readonly ip?: string | null;
    readonly deviceId?: string | null;
    readonly userAgent?: string | null;
  },
): Promise<void> {
  await transaction.query(
    `INSERT INTO security_events
       (id,principal_type,principal_id,session_id,event_type,success,ip,device_id,user_agent,
        metadata,created_at)
     VALUES ($1,'TRADER',$2,$3,$4,$5,$6::inet,$7,$8,'{}'::jsonb,$9)`,
    [
      randomUUID(),
      input.userId,
      input.sessionId,
      input.eventType,
      input.success,
      input.ip ?? null,
      input.deviceId ?? null,
      input.userAgent ?? null,
      input.occurredAt,
    ],
  );
}

@Injectable()
export class TraderAuthService {
  private readonly config = loadApiConfig();
  private readonly jwt = new SurfaceJwtService({
    secret: this.config.auth.trader.secret,
    issuer: this.config.auth.issuer,
    audience: this.config.auth.trader.audience,
    surface: "TRADER",
    role: "TRADER",
    accessTtlSeconds: this.config.auth.trader.accessTtlSeconds,
  });
  private readonly dummyHashPromise = hashPassword(
    "dummy-password-never-valid",
    this.config.auth.argon2,
  );
  readonly #names = lazyProfileNameCodec();

  constructor(
    @Inject(RuntimeClients) private readonly clients: RuntimeClients,
    @Inject(AUTH_TOKEN_DELIVERY) private readonly tokenDelivery: AuthTokenDeliveryPort,
    @Optional()
    @Inject(RealtimeRevocationService)
    private readonly realtimeRevocation?: RealtimeRevocationService,
    // F-03 (D-43): no IP-country source is wired yet; the default answers "unknown".
    @Optional()
    @Inject(GEO_IP_RESOLVER)
    private readonly geoIp: GeoIpResolver = new NoneGeoIpResolver(),
  ) {}

  async rateLimit(namespace: string, ...identities: readonly string[]): Promise<void> {
    await this.clients.connect();
    await assertRateLimit(
      new RedisSecurityCoordinator(this.clients.redis),
      `trader:${namespace}`,
      rateLimitFingerprint(namespace, ...identities),
      this.config.auth.rateLimit.maxAttempts,
      this.config.auth.rateLimit.windowSeconds,
    );
  }

  /**
   * S-07: independent per-IP and per-account windows for abuse-prone mutations. Changing the
   * email or account never resets the IP budget, and changing IP never resets the account's.
   */
  async rateLimitRequest(
    namespace: string,
    ip: string | undefined,
    account?: string,
  ): Promise<void> {
    await this.clients.connect();
    const coordinator = new RedisSecurityCoordinator(this.clients.redis);
    const { windowSeconds, maxAttempts, ipMaxAttempts } = this.config.auth.rateLimit;
    await assertRateLimit(
      coordinator,
      `trader:${namespace}:ip`,
      rateLimitFingerprint(ip ?? "unknown"),
      ipMaxAttempts,
      windowSeconds,
    );
    if (account !== undefined) {
      await assertRateLimit(
        coordinator,
        `trader:${namespace}:account`,
        rateLimitFingerprint(account),
        maxAttempts,
        windowSeconds,
      );
    }
  }

  async verifyPasswordReentry(
    userId: string,
    password: string,
    context: Readonly<{ ip: string | undefined; sessionId: string }>,
  ): Promise<boolean> {
    const audit = (eventType: string, success: boolean) =>
      securityEvent(this.clients.database, {
        userId,
        sessionId: context.sessionId,
        eventType,
        success,
        occurredAt: new Date(),
      });
    const attemptId = randomUUID();
    const coordinator = new RedisSecurityCoordinator(this.clients.redis);
    let keys: readonly string[];
    try {
      keys = [
        `rate:trader:payout-password:user:${rateLimitFingerprint(userId)}`,
        `rate:trader:payout-password:ip:${rateLimitFingerprint(canonicalClientIp(context.ip))}`,
      ];
      // connect() reports every failure as SECURITY_COORDINATION_UNAVAILABLE (R-06C).
      await this.clients.connect();
      if (!(await coordinator.reservePasswordAttempt(keys, attemptId))) {
        throw new TraderAuthError("RATE_LIMITED", "Payout password attempt limit exceeded");
      }
    } catch (error: unknown) {
      await audit("PAYOUT_PASSWORD_REENTRY_DENIED", false);
      throw error;
    }
    const selected = await this.clients.database
      .query<{ password_hash: string; status: string } & QueryResultRow>(
        `SELECT credential.password_hash,"user".status
         FROM trader_credentials credential
         JOIN users "user" ON "user".id=credential.user_id
        WHERE credential.user_id=$1`,
        [userId],
      )
      .catch(async (error: unknown) => {
        await audit("PAYOUT_PASSWORD_REENTRY_FAILED", false);
        throw error;
      });
    const row = selected.rows[0];
    const success =
      row !== undefined &&
      row.status === "ACTIVE" &&
      (await verifyPassword(row.password_hash, password).catch(() => false));
    await audit(
      success ? "PAYOUT_PASSWORD_REENTRY_SUCCEEDED" : "PAYOUT_PASSWORD_REENTRY_FAILED",
      success,
    );
    // Keep the reservation on DB/audit/Redis errors. A successful password must
    // never erase unrelated failures or permit a payout without its audit.
    if (success) {
      try {
        // R-06C: another request's timed-out command may have closed the shared connection
        // since the reservation. Reconnect first; a failure still keeps the reservation and
        // fails closed with a DENIED audit.
        await this.clients.connect();
        await coordinator.releaseSuccessfulPasswordAttempt(keys, attemptId);
      } catch (error: unknown) {
        await audit("PAYOUT_PASSWORD_REENTRY_DENIED", false);
        throw error;
      }
    }
    return success;
  }

  async register(
    input: RegisterInput,
    context: Readonly<{ ip?: string | undefined; userAgent?: string | undefined }> = {},
  ): Promise<Readonly<{ accepted: true }>> {
    // F-03: restricted declared or IP country is refused before any account work (D-08).
    assertCountriesAllowed([
      ["DECLARED", input.country],
      ["IP", await this.geoIp.countryOf(context.ip)],
    ]);
    const now = new Date();
    const userId = randomUUID();
    const tokenId = randomUUID();
    const verificationSecret = randomSecret();
    const verificationExpiresAt = expiresAt(now, this.config.auth.emailVerificationTtlSeconds);
    const passwordHash = await hashPassword(input.password, this.config.auth.argon2);
    // DB-02: names at rest as KYC-keyring ciphertext plus exact-search hashes; the plaintext copy is
    // still written until DB-02B so an older image keeps working.
    const names = this.#names().encode(input.firstName, input.lastName);
    try {
      await withTransaction(this.clients.database.pool, async (transaction) => {
        const displayNumber = await allocateDisplayNumber(transaction, "USER");
        await transaction.query(
          `INSERT INTO users
             (id,display_number,email_normalized,email_original,status,created_at,updated_at,version)
           VALUES ($1,$2,$3,$4,'ACTIVE',$5,$5,0)`,
          [userId, displayNumber.toString(), normalizeEmail(input.email), input.email.trim(), now],
        );
        await transaction.query(
          `INSERT INTO trader_profiles
             (user_id,first_name,last_name,country_code,marketing_consent,terms_accepted_at,
              privacy_accepted_at,risk_disclosure_accepted_at,created_at,updated_at,
              first_name_encrypted,last_name_encrypted,first_name_search_hmac,last_name_search_hmac)
           VALUES ($1,$2,$3,$4,$5,$6,$6,$6,$6,$6,$7,$8,$9,$10)`,
          [
            userId,
            input.firstName,
            input.lastName,
            input.country.toUpperCase(),
            input.acceptMarketing,
            now,
            names.firstNameEncrypted,
            names.lastNameEncrypted,
            names.firstNameSearchHmac,
            names.lastNameSearchHmac,
          ],
        );
        // L-03: evidence of exactly which version of each document was current when accepted.
        await recordCurrentAcceptances(transaction, {
          userId,
          types: REQUIRED_ACCEPTANCE_TYPES,
          context: "REGISTER",
          acceptedAt: now,
          ip: context.ip,
          userAgent: context.userAgent,
        });
        await transaction.query(
          `INSERT INTO trader_credentials
             (user_id,password_hash,password_changed_at,created_at,updated_at)
           VALUES ($1,$2,$3,$3,$3)`,
          [userId, passwordHash, now],
        );
        await transaction.query(
          `INSERT INTO email_verification_tokens
             (id,user_id,token_hash,created_at,expires_at,consumed_at,superseded_at)
           VALUES ($1,$2,$3,$4,$5,NULL,NULL)`,
          [tokenId, userId, secretHash(verificationSecret), now, verificationExpiresAt],
        );
        await transaction.query(
          `INSERT INTO outbox_messages
             (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,attempt_count)
           VALUES ($1,'TraderEmailVerificationRequested','User',$2,$3::jsonb,$4,$4,0)`,
          [
            randomUUID(),
            userId,
            JSON.stringify({
              userId,
              tokenId,
              encryptedMessage: this.tokenDelivery.prepare({
                kind: "EMAIL_VERIFICATION",
                recipientEmail: normalizeEmail(input.email),
                secret: verificationSecret,
                expiresAt: verificationExpiresAt,
              }),
            }),
            now,
          ],
        );
      });
    } catch (error: unknown) {
      if (
        typeof error === "object" &&
        error !== null &&
        "constraint" in error &&
        error.constraint === "users_email_normalized_unique"
      ) {
        // S-11: an existing email gets the same response (after the same Argon2 work) as a
        // new sign-up; the owner is told by email instead of the caller.
        await this.notifyExistingAccount(normalizeEmail(input.email), now);
        return Object.freeze({ accepted: true });
      }
      throw error;
    }
    return Object.freeze({ accepted: true });
  }

  /** Queues at most one "someone tried to register" notice per account per hour. */
  private async notifyExistingAccount(emailNormalized: string, now: Date): Promise<void> {
    await withTransaction(this.clients.database.pool, async (transaction) => {
      const user = await transaction.query<{ id: string } & QueryResultRow>(
        "SELECT id FROM users WHERE email_normalized=$1 FOR UPDATE",
        [emailNormalized],
      );
      const userId = user.rows[0]?.id;
      if (userId === undefined) return;
      const recent = await transaction.query(
        `SELECT 1 FROM outbox_messages
          WHERE event_type='TraderRegistrationAttempted' AND aggregate_id=$1 AND created_at>$2
          LIMIT 1`,
        [userId, new Date(now.getTime() - REGISTRATION_NOTICE_INTERVAL_MS)],
      );
      if (recent.rowCount !== 0) return;
      await transaction.query(
        `INSERT INTO outbox_messages
           (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,attempt_count)
         VALUES ($1,'TraderRegistrationAttempted','User',$2,$3::jsonb,$4,$4,0)`,
        [
          randomUUID(),
          userId,
          JSON.stringify({
            userId,
            encryptedMessage: this.tokenDelivery.prepare({
              kind: "ACCOUNT_EXISTS",
              recipientEmail: emailNormalized,
              secret: "",
              expiresAt: new Date(now.getTime() + REGISTRATION_NOTICE_TTL_MS),
            }),
          }),
          now,
        ],
      );
    });
  }

  async verifyEmail(secret: string): Promise<Readonly<{ verified: true }>> {
    const now = new Date();
    return withTransaction(this.clients.database.pool, async (transaction) => {
      const token = await transaction.query<{ id: string; user_id: string } & QueryResultRow>(
        `SELECT id,user_id FROM email_verification_tokens
          WHERE token_hash=$1 AND consumed_at IS NULL AND superseded_at IS NULL AND expires_at>$2
          FOR UPDATE`,
        [secretHash(secret), now],
      );
      const row = token.rows[0];
      if (row === undefined)
        throw new TraderAuthError(
          "VERIFICATION_TOKEN_INVALID",
          "Verification token is invalid or expired",
        );
      const consumed = await transaction.query(
        "UPDATE email_verification_tokens SET consumed_at=$2 WHERE id=$1 AND consumed_at IS NULL",
        [row.id, now],
      );
      if (consumed.rowCount !== 1)
        throw new TraderAuthError(
          "VERIFICATION_TOKEN_INVALID",
          "Verification token is invalid or expired",
        );
      await transaction.query(
        "UPDATE users SET email_verified_at=COALESCE(email_verified_at,$2),updated_at=$2,version=version+1 WHERE id=$1",
        [row.user_id, now],
      );
      await securityEvent(transaction, {
        userId: row.user_id,
        sessionId: null,
        eventType: "EMAIL_VERIFIED",
        success: true,
        occurredAt: now,
      });
      return Object.freeze({ verified: true as const });
    });
  }

  async resendVerification(email: string): Promise<Readonly<{ accepted: true }>> {
    const startedAt = performance.now();
    const user = await this.clients.database.query<
      { id: string; email_verified_at: Date | null } & QueryResultRow
    >("SELECT id,email_verified_at FROM users WHERE email_normalized=$1", [normalizeEmail(email)]);
    const row = user.rows[0];
    if (row === undefined || row.email_verified_at !== null)
      return acceptedRecoveryResponse(startedAt);
    const now = new Date();
    const tokenId = randomUUID();
    const secret = randomSecret();
    const verificationExpiresAt = expiresAt(now, this.config.auth.emailVerificationTtlSeconds);
    await withTransaction(this.clients.database.pool, async (transaction) => {
      await transaction.query(
        `UPDATE email_verification_tokens SET superseded_at=$2
          WHERE user_id=$1 AND consumed_at IS NULL AND superseded_at IS NULL`,
        [row.id, now],
      );
      await transaction.query(
        `INSERT INTO email_verification_tokens
           (id,user_id,token_hash,created_at,expires_at) VALUES ($1,$2,$3,$4,$5)`,
        [tokenId, row.id, secretHash(secret), now, verificationExpiresAt],
      );
      await transaction.query(
        `INSERT INTO outbox_messages
           (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,attempt_count)
         VALUES ($1,'TraderEmailVerificationRequested','User',$2,$3::jsonb,$4,$4,0)`,
        [
          randomUUID(),
          row.id,
          JSON.stringify({
            userId: row.id,
            tokenId,
            encryptedMessage: this.tokenDelivery.prepare({
              kind: "EMAIL_VERIFICATION",
              recipientEmail: normalizeEmail(email),
              secret,
              expiresAt: verificationExpiresAt,
            }),
          }),
          now,
        ],
      );
    });
    return acceptedRecoveryResponse(startedAt);
  }

  async login(
    input: LoginInput,
    context: LoginContext = {},
  ): Promise<Readonly<{ accessToken: string; refreshCredential: string; expiresIn: number }>> {
    const result = await this.clients.database.query<LoginRow>(
      `SELECT users.id,users.status,users.token_version,users.email_verified_at,credentials.password_hash
         FROM users JOIN trader_credentials credentials ON credentials.user_id=users.id
        WHERE users.email_normalized=$1`,
      [normalizeEmail(input.email)],
    );
    const row = result.rows[0];
    const validPassword = await verifyPassword(
      row?.password_hash ?? (await this.dummyHashPromise),
      input.password,
    ).catch(() => false);
    if (row === undefined || !validPassword) {
      await securityEvent(this.clients.database, {
        userId: row?.id ?? null,
        sessionId: null,
        eventType: "TRADER_LOGIN_FAILED",
        success: false,
        occurredAt: new Date(),
      });
      throw new TraderAuthError("INVALID_CREDENTIALS", "Invalid email or password");
    }
    if (row.status !== "ACTIVE") {
      await securityEvent(this.clients.database, {
        userId: row.id,
        sessionId: null,
        eventType: "TRADER_LOGIN_BLOCKED",
        success: false,
        occurredAt: new Date(),
      });
      throw new TraderAuthError("INVALID_CREDENTIALS", "Invalid email or password");
    }
    if (row.email_verified_at === null)
      throw new TraderAuthError("EMAIL_NOT_VERIFIED", "Email verification is required");
    const network = {
      ip: loginIp(context.ip),
      deviceId: input.deviceId ?? null,
      userAgent: loginUserAgent(context.userAgent),
    };
    const session = await this.createSession(row.id, asBigInt(row.token_version), network);
    await securityEvent(this.clients.database, {
      userId: row.id,
      sessionId: decodeRefreshCredential(session.refreshCredential).sessionId,
      eventType: "TRADER_LOGIN_SUCCEEDED",
      success: true,
      occurredAt: new Date(),
      ...network,
    });
    return session;
  }

  private async createSession(
    userId: string,
    tokenVersion: bigint,
    network: Readonly<{ ip: string | null; deviceId: string | null; userAgent: string | null }>,
  ): Promise<Readonly<{ accessToken: string; refreshCredential: string; expiresIn: number }>> {
    const now = new Date();
    const sessionId = randomUUID();
    const familyId = randomUUID();
    const refreshSecret = randomSecret();
    await this.clients.database.query(
      `INSERT INTO trader_sessions
         (id,user_id,device_id,refresh_family_id,refresh_secret_hash,rotation_counter,token_version,
          created_ip,last_ip,user_agent,created_at,last_active_at,expires_at,version)
       VALUES ($1,$2,$3,$4,$5,0,$6,$7::inet,$7::inet,$8,$9,$9,$10,0)`,
      [
        sessionId,
        userId,
        network.deviceId,
        familyId,
        secretHash(refreshSecret),
        tokenVersion.toString(),
        network.ip,
        network.userAgent,
        now,
        expiresAt(now, this.config.auth.trader.sessionTtlSeconds),
      ],
    );
    const accessToken = await this.jwt.sign({
      subjectId: userId,
      sessionId,
      tokenVersion,
      jwtId: randomUUID(),
      issuedAt: now,
    });
    return Object.freeze({
      accessToken,
      refreshCredential: encodeRefreshCredential(sessionId, refreshSecret),
      expiresIn: this.config.auth.trader.accessTtlSeconds,
    });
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
      const result = await transaction.query<TraderSessionRow>(
        `SELECT session.*,users.status AS user_status,users.token_version AS user_token_version,
                ($2::timestamptz <= session.previous_refresh_rotated_at)
                  AS previous_attempt_was_concurrent
           FROM trader_sessions session JOIN users ON users.id=session.user_id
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
      if (
        session.revoked_at !== null ||
        session.expires_at <= databaseNow.database_now ||
        session.user_status !== "ACTIVE" ||
        asBigInt(session.token_version) !== asBigInt(session.user_token_version)
      ) {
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
        const revoked = await transaction.query<{ id: string } & QueryResultRow>(
          "UPDATE trader_sessions SET revoked_at=COALESCE(revoked_at,$2),revoke_reason='REFRESH_REUSE',version=version+1 WHERE refresh_family_id=$1 AND revoked_at IS NULL RETURNING id",
          [session.refresh_family_id, databaseNow.database_now_text],
        );
        await securityEvent(transaction, {
          userId: session.user_id,
          sessionId: session.id,
          eventType: "REFRESH_REUSE_DETECTED",
          success: false,
          occurredAt: databaseNow.database_now,
        });
        return {
          kind: "REUSE",
          userId: session.user_id,
          sessionIds: revoked.rows.map((row) => row.id),
        } as const;
      }
      const rotated = await transaction.query(
        `UPDATE trader_sessions session
            SET previous_refresh_secret_hash=refresh_secret_hash,refresh_secret_hash=$2,
                previous_refresh_rotated_at=$3::timestamptz,
                rotation_counter=rotation_counter+1,last_refresh_at=$3::timestamptz,
                last_active_at=$3::timestamptz,version=version+1
          WHERE session.id=$1
            AND session.refresh_secret_hash=$4
            AND session.previous_refresh_secret_hash IS NOT DISTINCT FROM $5
            AND session.revoked_at IS NULL
            AND session.expires_at>$3::timestamptz
            AND EXISTS (
              SELECT 1 FROM users
               WHERE users.id=session.user_id
                 AND users.status='ACTIVE'
                 AND users.token_version=session.token_version
            )`,
        [
          session.id,
          secretHash(nextSecret),
          databaseNow.database_now_text,
          session.refresh_secret_hash,
          session.previous_refresh_secret_hash,
        ],
      );
      if (rotated.rowCount !== 1) return { kind: "STALE" } as const;
      return { kind: "SUCCESS", session } as const;
    });
    if (outcome.kind === "REUSE") {
      for (const sessionId of outcome.sessionIds) {
        await this.realtimeRevocation?.revoke({ userId: outcome.userId, sessionId });
      }
    }
    if (outcome.kind !== "SUCCESS") {
      throw new TraderAuthError(
        outcome.kind === "REUSE" ? "REFRESH_REUSE_DETECTED" : "REFRESH_INVALID",
        "Refresh credential is invalid",
      );
    }
    const tokenVersion = asBigInt(outcome.session.user_token_version);
    const issuedAt = new Date();
    return Object.freeze({
      accessToken: await this.jwt.sign({
        subjectId: outcome.session.user_id,
        sessionId: outcome.session.id,
        tokenVersion,
        jwtId: randomUUID(),
        issuedAt,
      }),
      refreshCredential: encodeRefreshCredential(outcome.session.id, nextSecret),
      expiresIn: this.config.auth.trader.accessTtlSeconds,
    });
  }

  async authenticate(accessToken: string): Promise<SessionPrincipal> {
    const principal = await this.jwt.verify(accessToken);
    const result = await this.clients.database.query<TraderSessionRow>(
      `SELECT session.*,users.status AS user_status,users.token_version AS user_token_version
         FROM trader_sessions session JOIN users ON users.id=session.user_id
        WHERE session.id=$1 AND session.user_id=$2`,
      [principal.sessionId, principal.subjectId],
    );
    const session = result.rows[0];
    const now = new Date();
    if (
      session === undefined ||
      session.revoked_at !== null ||
      session.expires_at <= now ||
      session.user_status !== "ACTIVE" ||
      principal.tokenVersion !== asBigInt(session.token_version) ||
      principal.tokenVersion !== asBigInt(session.user_token_version)
    ) {
      throw new TraderAuthError("SESSION_INVALID", "Authentication session is invalid");
    }
    return principal;
  }

  /**
   * Signature and expiry check only (no session lookup): the subject of a valid trader access token,
   * else null. The policy re-acceptance guard uses it; controllers still run `authenticate`.
   */
  async tokenSubject(accessToken: string): Promise<string | null> {
    try {
      return (await this.jwt.verify(accessToken)).subjectId;
    } catch {
      return null;
    }
  }

  async logout(principal: SessionPrincipal): Promise<void> {
    const revoked = await this.clients.database.query<{ id: string } & QueryResultRow>(
      "UPDATE trader_sessions SET revoked_at=COALESCE(revoked_at,CURRENT_TIMESTAMP),revoke_reason='LOGOUT',version=version+1 WHERE id=$1 AND user_id=$2 RETURNING id",
      [principal.sessionId, principal.subjectId],
    );
    for (const row of revoked.rows) {
      await this.realtimeRevocation?.revoke({ userId: principal.subjectId, sessionId: row.id });
    }
  }

  async logoutAll(principal: SessionPrincipal): Promise<void> {
    const now = new Date();
    await withTransaction(this.clients.database.pool, async (transaction) => {
      await transaction.query(
        "UPDATE users SET token_version=token_version+1,updated_at=$2,version=version+1 WHERE id=$1",
        [principal.subjectId, now],
      );
      await transaction.query(
        "UPDATE trader_sessions SET revoked_at=COALESCE(revoked_at,$2),revoke_reason='LOGOUT_ALL',version=version+1 WHERE user_id=$1 AND revoked_at IS NULL",
        [principal.subjectId, now],
      );
      await securityEvent(transaction, {
        userId: principal.subjectId,
        sessionId: principal.sessionId,
        eventType: "LOGOUT_ALL",
        success: true,
        occurredAt: now,
      });
    });
    await this.realtimeRevocation?.revoke({ userId: principal.subjectId });
  }

  async listSessions(principal: SessionPrincipal): Promise<readonly Record<string, unknown>[]> {
    const result = await this.clients.database.query<QueryResultRow>(
      `SELECT id,device_id,user_agent,created_ip::text,last_ip::text,created_at,last_active_at,
              expires_at,revoked_at
         FROM trader_sessions WHERE user_id=$1 ORDER BY last_active_at DESC`,
      [principal.subjectId],
    );
    return Object.freeze(result.rows.map((row) => Object.freeze({ ...row })));
  }

  async revokeSession(principal: SessionPrincipal, sessionId: string): Promise<void> {
    const revoked = await this.clients.database.query<{ id: string } & QueryResultRow>(
      "UPDATE trader_sessions SET revoked_at=COALESCE(revoked_at,CURRENT_TIMESTAMP),revoke_reason='USER_REVOKED',version=version+1 WHERE id=$1 AND user_id=$2 RETURNING id",
      [sessionId, principal.subjectId],
    );
    for (const row of revoked.rows) {
      await this.realtimeRevocation?.revoke({ userId: principal.subjectId, sessionId: row.id });
    }
  }

  async forgotPassword(email: string): Promise<Readonly<{ accepted: true }>> {
    const startedAt = performance.now();
    const result = await this.clients.database.query<{ id: string } & QueryResultRow>(
      "SELECT id FROM users WHERE email_normalized=$1",
      [normalizeEmail(email)],
    );
    const user = result.rows[0];
    if (user === undefined) return acceptedRecoveryResponse(startedAt);
    const now = new Date();
    const tokenId = randomUUID();
    const secret = randomSecret();
    const resetExpiresAt = expiresAt(now, this.config.auth.passwordResetTtlSeconds);
    await withTransaction(this.clients.database.pool, async (transaction) => {
      await transaction.query(
        "INSERT INTO password_reset_tokens (id,user_id,token_hash,created_at,expires_at) VALUES ($1,$2,$3,$4,$5)",
        [tokenId, user.id, secretHash(secret), now, resetExpiresAt],
      );
      await transaction.query(
        `INSERT INTO outbox_messages
           (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,attempt_count)
         VALUES ($1,'TraderPasswordResetRequested','User',$2,$3::jsonb,$4,$4,0)`,
        [
          randomUUID(),
          user.id,
          JSON.stringify({
            userId: user.id,
            tokenId,
            encryptedMessage: this.tokenDelivery.prepare({
              kind: "PASSWORD_RESET",
              recipientEmail: normalizeEmail(email),
              secret,
              expiresAt: resetExpiresAt,
            }),
          }),
          now,
        ],
      );
    });
    return acceptedRecoveryResponse(startedAt);
  }

  async resetPassword(input: ResetPasswordInput): Promise<Readonly<{ reset: true }>> {
    const passwordHash = await hashPassword(input.password, this.config.auth.argon2);
    const now = new Date();
    const userId = await withTransaction(this.clients.database.pool, async (transaction) => {
      const result = await transaction.query<{ id: string; user_id: string } & QueryResultRow>(
        "SELECT id,user_id FROM password_reset_tokens WHERE token_hash=$1 AND consumed_at IS NULL AND expires_at>$2 FOR UPDATE",
        [secretHash(input.token), now],
      );
      const token = result.rows[0];
      if (token === undefined)
        throw new TraderAuthError(
          "PASSWORD_RESET_TOKEN_INVALID",
          "Password reset token is invalid or expired",
        );
      await transaction.query(
        "UPDATE password_reset_tokens SET consumed_at=$2 WHERE id=$1 AND consumed_at IS NULL",
        [token.id, now],
      );
      await transaction.query(
        "UPDATE trader_credentials SET password_hash=$2,password_changed_at=$3,updated_at=$3 WHERE user_id=$1",
        [token.user_id, passwordHash, now],
      );
      await transaction.query(
        "UPDATE users SET token_version=token_version+1,updated_at=$2,version=version+1 WHERE id=$1",
        [token.user_id, now],
      );
      await transaction.query(
        "UPDATE trader_sessions SET revoked_at=COALESCE(revoked_at,$2),revoke_reason='PASSWORD_RESET',version=version+1 WHERE user_id=$1 AND revoked_at IS NULL",
        [token.user_id, now],
      );
      await securityEvent(transaction, {
        userId: token.user_id,
        sessionId: null,
        eventType: "PASSWORD_RESET",
        success: true,
        occurredAt: now,
      });
      await transaction.query(
        `INSERT INTO outbox_messages
           (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,attempt_count)
         VALUES ($1,'TraderPasswordResetCompleted','User',$2,$3::jsonb,$4,$4,0)`,
        [randomUUID(), token.user_id, JSON.stringify({ userId: token.user_id }), now],
      );
      return token.user_id;
    });
    await this.realtimeRevocation?.revoke({ userId });
    return Object.freeze({ reset: true as const });
  }
}
