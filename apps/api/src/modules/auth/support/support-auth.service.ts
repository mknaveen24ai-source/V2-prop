import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { withTransaction, type DatabaseTransaction, type QueryResultRow } from "@propfirm/database";
import { setAdminAuditActor, recordAdminAuditEvent } from "../../../platform/audit/index.js";
import { RuntimeClients } from "../../../platform/infrastructure/runtime-clients.js";
import type { SessionPrincipal } from "../../../platform/security/auth-surface.js";
import {
  assertRateLimit,
  rateLimitFingerprint,
  RedisSecurityCoordinator,
} from "../../../platform/security/redis-security.js";
import {
  constantTimeHashEqual,
  decodeRefreshCredential,
  encodeRefreshCredential,
  hashPassword,
  randomSecret,
  secretHash,
  SurfaceJwtService,
  verifyPassword,
} from "../shared/index.js";
import type { SupportLoginInput } from "./support-auth.schemas.js";

interface SupportLoginRow extends QueryResultRow {
  readonly id: string;
  readonly password_hash: string;
  readonly status: string;
  readonly token_version: string | bigint;
}

interface SupportSessionRow extends QueryResultRow {
  readonly id: string;
  readonly support_agent_id: string;
  readonly refresh_family_id: string;
  readonly refresh_secret_hash: string;
  readonly previous_refresh_secret_hash: string | null;
  readonly previous_refresh_rotated_at: Date | null;
  readonly previous_attempt_was_concurrent: boolean | null;
  readonly token_version: string | bigint;
  readonly expires_at: Date;
  readonly revoked_at: Date | null;
  readonly agent_status: string;
  readonly agent_token_version: string | bigint;
}

export const SUPPORT_PERMISSION_KEYS = Object.freeze([
  "ticket.list",
  "ticket.read",
  "ticket.claim",
  "ticket.release",
  "ticket.reply",
  "ticket.internal_note",
  "ticket.transfer_allowed",
  "ticket.escalate",
  "ticket.resolve",
  "ticket.reopen",
  "ticket.priority.update_allowed",
  "ticket.category.update_allowed",
  "context.user.read",
  "context.account.read",
  "context.challenge.read",
  "context.funded.read",
  "context.trade.read",
  "context.risk.read",
  "context.payment.read",
  "context.payout.read",
  "context.kyc_status.read",
  "context.competition.read",
  "context.certificate.read",
  "context.prior_tickets.read",
  "support.supervisor.override_owner",
  "support.supervisor.reassign_any",
  "support.supervisor.manage_queue",
  "support.supervisor.manage_templates",
  "support.supervisor.manage_team_views",
  "support.analytics.read_team",
  "support.agents.read_workload",
] as const);

export type SupportPermission = (typeof SUPPORT_PERMISSION_KEYS)[number];

const SUPPORT_PERMISSION_CATALOG: ReadonlySet<string> = new Set(SUPPORT_PERMISSION_KEYS);

export class SupportAuthError extends Error {
  override readonly name = "SupportAuthError";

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

async function supportSecurityEvent(
  transaction: Pick<DatabaseTransaction, "query">,
  input: {
    readonly agentId: string | null;
    readonly sessionId: string | null;
    readonly eventType: string;
    readonly success: boolean;
    readonly occurredAt: Date;
  },
): Promise<void> {
  await transaction.query(
    `INSERT INTO security_events
       (id,principal_type,principal_id,session_id,event_type,success,metadata,created_at)
     VALUES ($1,'SUPPORT',$2,$3,$4,$5,'{}'::jsonb,$6)`,
    [
      randomUUID(),
      input.agentId,
      input.sessionId,
      input.eventType,
      input.success,
      input.occurredAt,
    ],
  );
}

@Injectable()
export class SupportAuthService {
  private readonly config = loadApiConfig();
  private readonly jwt = new SurfaceJwtService({
    secret: this.config.auth.support.secret,
    issuer: this.config.auth.issuer,
    audience: this.config.auth.support.audience,
    surface: "SUPPORT",
    role: "SUPPORT_AGENT",
    accessTtlSeconds: this.config.auth.support.accessTtlSeconds,
  });
  private readonly dummyHashPromise = hashPassword(
    "dummy-password-never-valid",
    this.config.auth.argon2,
  );

  constructor(@Inject(RuntimeClients) private readonly clients: RuntimeClients) {}

  async rateLimit(namespace: string, ...identities: readonly string[]): Promise<void> {
    await this.clients.connect();
    await assertRateLimit(
      new RedisSecurityCoordinator(this.clients.redis),
      `support:${namespace}`,
      rateLimitFingerprint(namespace, ...identities),
      this.config.auth.rateLimit.maxAttempts,
      this.config.auth.rateLimit.windowSeconds,
    );
  }

  async login(
    input: SupportLoginInput,
  ): Promise<Readonly<{ accessToken: string; refreshCredential: string; expiresIn: number }>> {
    const result = await this.clients.database.query<SupportLoginRow>(
      `SELECT agent.id,agent.status,agent.token_version,credential.password_hash
         FROM support_agents agent
         JOIN support_credentials credential ON credential.support_agent_id=agent.id
        WHERE agent.email_normalized=$1`,
      [normalizeEmail(input.email)],
    );
    const row = result.rows[0];
    const validPassword = await verifyPassword(
      row?.password_hash ?? (await this.dummyHashPromise),
      input.password,
    ).catch(() => false);
    if (row === undefined || !validPassword || row.status !== "ACTIVE") {
      await supportSecurityEvent(this.clients.database, {
        agentId: row?.id ?? null,
        sessionId: null,
        eventType: "SUPPORT_LOGIN_FAILED",
        success: false,
        occurredAt: new Date(),
      });
      throw new SupportAuthError("INVALID_CREDENTIALS", "Invalid email or password");
    }

    const now = new Date();
    const sessionId = randomUUID();
    const familyId = randomUUID();
    const refreshSecret = randomSecret();
    await this.clients.database.query(
      `INSERT INTO support_sessions
         (id,support_agent_id,device_id,refresh_family_id,refresh_secret_hash,rotation_counter,
          token_version,created_at,last_active_at,expires_at,version)
       VALUES ($1,$2,$3,$4,$5,0,$6,$7,$7,$8,0)`,
      [
        sessionId,
        row.id,
        input.deviceId ?? null,
        familyId,
        secretHash(refreshSecret),
        asBigInt(row.token_version).toString(),
        now,
        expiresAt(now, this.config.auth.support.sessionTtlSeconds),
      ],
    );
    await supportSecurityEvent(this.clients.database, {
      agentId: row.id,
      sessionId,
      eventType: "SUPPORT_LOGIN_SUCCEEDED",
      success: true,
      occurredAt: now,
    });
    return Object.freeze({
      accessToken: await this.jwt.sign({
        subjectId: row.id,
        sessionId,
        tokenVersion: asBigInt(row.token_version),
        jwtId: randomUUID(),
        issuedAt: now,
      }),
      refreshCredential: encodeRefreshCredential(sessionId, refreshSecret),
      expiresIn: this.config.auth.support.accessTtlSeconds,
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
      const result = await transaction.query<SupportSessionRow>(
        `SELECT session.*,agent.status AS agent_status,agent.token_version AS agent_token_version,
                ($2::timestamptz <= session.previous_refresh_rotated_at)
                  AS previous_attempt_was_concurrent
           FROM support_sessions session
           JOIN support_agents agent ON agent.id=session.support_agent_id
          WHERE session.id=$1
          FOR UPDATE OF session`,
        [parsed.sessionId, attemptStartedAt],
      );
      const session = result.rows[0];
      if (session === undefined) return { kind: "INVALID" } as const;
      const clock = await transaction.query<
        { database_now: Date; database_now_text: string } & QueryResultRow
      >(
        `SELECT database_now,database_now::text AS database_now_text
           FROM (SELECT clock_timestamp() AS database_now) clock`,
        [],
      );
      const databaseNow = clock.rows[0];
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
        session.agent_status !== "ACTIVE" ||
        asBigInt(session.token_version) !== asBigInt(session.agent_token_version)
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
        await transaction.query(
          `UPDATE support_sessions SET revoked_at=COALESCE(revoked_at,$2),
                  revoke_reason='REFRESH_REUSE',version=version+1
            WHERE refresh_family_id=$1 AND revoked_at IS NULL`,
          [session.refresh_family_id, databaseNow.database_now_text],
        );
        await supportSecurityEvent(transaction, {
          agentId: session.support_agent_id,
          sessionId: session.id,
          eventType: "SUPPORT_REFRESH_REUSE_DETECTED",
          success: false,
          occurredAt: databaseNow.database_now,
        });
        return { kind: "REUSE" } as const;
      }
      const rotated = await transaction.query(
        `UPDATE support_sessions session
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
              SELECT 1 FROM support_agents agent
               WHERE agent.id=session.support_agent_id
                 AND agent.status='ACTIVE'
                 AND agent.token_version=session.token_version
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
    if (outcome.kind !== "SUCCESS") {
      throw new SupportAuthError(
        outcome.kind === "REUSE" ? "SUPPORT_REFRESH_REUSE_DETECTED" : "SUPPORT_REFRESH_INVALID",
        "Support refresh credential is invalid",
      );
    }
    const tokenVersion = asBigInt(outcome.session.agent_token_version);
    return Object.freeze({
      accessToken: await this.jwt.sign({
        subjectId: outcome.session.support_agent_id,
        sessionId: outcome.session.id,
        tokenVersion,
        jwtId: randomUUID(),
      }),
      refreshCredential: encodeRefreshCredential(outcome.session.id, nextSecret),
      expiresIn: this.config.auth.support.accessTtlSeconds,
    });
  }

  async authenticate(accessToken: string): Promise<SessionPrincipal> {
    const principal = await this.jwt.verify(accessToken);
    const result = await this.clients.database.query<SupportSessionRow>(
      `SELECT session.*,agent.status AS agent_status,agent.token_version AS agent_token_version
         FROM support_sessions session
         JOIN support_agents agent ON agent.id=session.support_agent_id
        WHERE session.id=$1 AND session.support_agent_id=$2`,
      [principal.sessionId, principal.subjectId],
    );
    const session = result.rows[0];
    if (
      session === undefined ||
      session.revoked_at !== null ||
      session.expires_at <= new Date() ||
      session.agent_status !== "ACTIVE" ||
      principal.tokenVersion !== asBigInt(session.token_version) ||
      principal.tokenVersion !== asBigInt(session.agent_token_version)
    ) {
      throw new SupportAuthError("SUPPORT_SESSION_INVALID", "Support session is invalid");
    }
    // O-02: the authenticated actor becomes the actor of the request's audit event.
    setAdminAuditActor(principal);
    return principal;
  }

  async authorize(principal: SessionPrincipal, permission: SupportPermission): Promise<void> {
    if (!(await this.hasPermission(principal, permission))) {
      throw new SupportAuthError("SUPPORT_PERMISSION_DENIED", "Support permission is denied");
    }
  }

  async hasPermission(
    principal: SessionPrincipal,
    permission: SupportPermission,
  ): Promise<boolean> {
    if (!SUPPORT_PERMISSION_CATALOG.has(permission)) return false;
    const row = await this.clients.database.query<QueryResultRow>(
      `SELECT 1 FROM support_agent_permissions permission
         JOIN support_agents agent ON agent.id=permission.support_agent_id
         JOIN support_sessions session ON session.support_agent_id=agent.id
        WHERE permission.support_agent_id=$1 AND permission.permission_key=$2
          AND session.id=$3 AND session.revoked_at IS NULL
          AND session.expires_at>CURRENT_TIMESTAMP AND agent.status='ACTIVE'
          AND session.token_version=$4 AND agent.token_version=$4`,
      [principal.subjectId, permission, principal.sessionId, principal.tokenVersion.toString()],
    );
    return row.rowCount === 1;
  }

  async logout(principal: SessionPrincipal): Promise<void> {
    await withTransaction(this.clients.database.pool, async (transaction) => {
      await transaction.query(
        `UPDATE support_sessions SET revoked_at=COALESCE(revoked_at,CURRENT_TIMESTAMP),
                revoke_reason='LOGOUT',version=version+1
          WHERE id=$1 AND support_agent_id=$2`,
        [principal.sessionId, principal.subjectId],
      );
      await recordAdminAuditEvent(transaction, {
        targetId: principal.sessionId,
        after: { revoked: true, reason: "LOGOUT" },
      });
    });
  }

  async logoutAll(principal: SessionPrincipal): Promise<void> {
    await withTransaction(this.clients.database.pool, async (transaction) => {
      const now = new Date();
      await transaction.query(
        `UPDATE support_agents SET token_version=token_version+1,updated_at=$2,version=version+1
          WHERE id=$1`,
        [principal.subjectId, now],
      );
      await transaction.query(
        `UPDATE support_sessions SET revoked_at=COALESCE(revoked_at,$2),
                revoke_reason='LOGOUT_ALL',version=version+1
          WHERE support_agent_id=$1 AND revoked_at IS NULL`,
        [principal.subjectId, now],
      );
      await supportSecurityEvent(transaction, {
        agentId: principal.subjectId,
        sessionId: principal.sessionId,
        eventType: "SUPPORT_LOGOUT_ALL",
        success: true,
        occurredAt: now,
      });
    });
  }

  async listSessions(principal: SessionPrincipal) {
    const result = await this.clients.database.query<
      {
        id: string;
        device_id: string | null;
        user_agent: string | null;
        created_at: Date;
        last_active_at: Date;
        expires_at: Date;
        revoked_at: Date | null;
      } & QueryResultRow
    >(
      `SELECT id,device_id,user_agent,created_at,last_active_at,expires_at,revoked_at
         FROM support_sessions WHERE support_agent_id=$1 ORDER BY last_active_at DESC`,
      [principal.subjectId],
    );
    return Object.freeze(
      result.rows.map((row) =>
        Object.freeze({
          id: row.id,
          current: row.id === principal.sessionId,
          deviceId: row.device_id,
          userAgent: row.user_agent,
          createdAt: row.created_at.toISOString(),
          lastActiveAt: row.last_active_at.toISOString(),
          expiresAt: row.expires_at.toISOString(),
          revokedAt: row.revoked_at?.toISOString() ?? null,
        }),
      ),
    );
  }

  async revokeSession(principal: SessionPrincipal, sessionId: string): Promise<void> {
    await withTransaction(this.clients.database.pool, async (transaction) => {
      const result = await transaction.query(
        `UPDATE support_sessions SET revoked_at=COALESCE(revoked_at,CURRENT_TIMESTAMP),
                revoke_reason='SUPPORT_REVOKED',version=version+1
          WHERE id=$1 AND support_agent_id=$2`,
        [sessionId, principal.subjectId],
      );
      if (result.rowCount !== 1) {
        throw new SupportAuthError("SUPPORT_SESSION_NOT_FOUND", "Support session was not found");
      }
      await recordAdminAuditEvent(transaction, {
        targetId: sessionId,
        after: { revoked: true, reason: "SUPPORT_REVOKED" },
      });
    });
  }
}
