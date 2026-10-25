import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { decimalFromString, decimalToString } from "@propfirm/shared/decimal";
import { withTransaction, type DatabaseTransaction, type QueryResultRow } from "@propfirm/database";
import { generateSecret, generateURI, verify as verifyTotp } from "otplib";
import { recordAdminAuditEvent } from "../../platform/audit/index.js";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import {
  AUTH_TOKEN_DELIVERY,
  encryptTotpSecret,
  decryptTotpSecret,
  hashPassword,
  randomSecret,
  secretHash,
  type AuthTokenDeliveryPort,
} from "../auth/shared/index.js";
import type {
  AdminListFilters,
  AdminReasonInput,
  AuditFilters,
  ChangeAdminAccessInput,
  CreateAdminInput,
  GovernanceDecisionInput,
  GovernanceFilters,
  GovernanceRequestInput,
  InvitationCompleteInput,
  InvitationSetupInput,
} from "./admin-governance.schemas.js";

export interface AdminActionContext {
  readonly actorId: string;
  readonly actorRole: "ADMIN" | "SUPER_ADMIN";
  readonly sessionId: string;
  readonly requestId: string;
  readonly correlationId: string | null;
}

interface AdminRow extends QueryResultRow {
  id: string;
  email_normalized: string;
  email_original: string;
  display_name: string;
  role: "ADMIN" | "SUPER_ADMIN";
  status: "INVITED" | "ACTIVE" | "SUSPENDED" | "DEACTIVATED";
  token_version: string;
  two_factor_enabled: boolean;
  created_at: Date;
  updated_at: Date;
  version: string;
}

interface AuditRow extends QueryResultRow {
  id: string;
  principal_type: string;
  principal_id: string | null;
  session_id: string | null;
  event_type: string;
  success: boolean | null;
  metadata: unknown;
  created_at: Date;
  actor_email: string | null;
  actor_name: string | null;
  actor_role: string | null;
}

interface GovernanceRow extends QueryResultRow {
  id: string;
  requester_admin_id: string;
  requester_name: string;
  action_type: "ADMIN_ACCESS_REVIEW" | "FORCE_SET_BALANCE";
  target_type: string;
  target_id: string;
  reason: string;
  payload: unknown;
  status: "REQUESTED" | "APPROVED" | "REJECTED";
  execution_status: "NOT_STARTED" | "AWAITING_EXECUTION" | "EXECUTED";
  created_at: Date;
  approver_admin_id: string | null;
  approver_name: string | null;
  decision_reason: string | null;
  decision_at: Date | null;
}

interface InvitationRow extends QueryResultRow {
  id: string;
  admin_id: string;
  email_original: string;
  status: string;
  admin_role: string;
  token_hash: string;
  totp_secret_encrypted: string | null;
  expires_at: Date;
  consumed_at: Date | null;
}

export class AdminGovernanceError extends Error {
  override readonly name = "AdminGovernanceError";
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function object(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function iso(value: Date | null): string | null {
  return value?.toISOString() ?? null;
}

function adminSummary(row: AdminRow, permissions: readonly string[] = []) {
  return Object.freeze({
    id: row.id,
    email: row.email_original,
    displayName: row.display_name,
    role: row.role,
    status: row.status,
    permissions: Object.freeze([...permissions]),
    twoFactorEnabled: row.two_factor_enabled,
    tokenVersion: row.token_version,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    version: row.version,
  });
}

function safeAdminState(row: AdminRow, permissions: readonly string[]) {
  return {
    id: row.id,
    email: row.email_original,
    displayName: row.display_name,
    role: row.role,
    status: row.status,
    permissions: [...permissions],
    twoFactorEnabled: row.two_factor_enabled,
    tokenVersion: row.token_version,
  };
}

export async function audit(
  transaction: Pick<DatabaseTransaction, "query">,
  context: AdminActionContext,
  input: {
    eventType: string;
    targetType: string;
    targetId: string;
    reason: string;
    before: unknown;
    after: unknown;
    occurredAt: Date;
  },
): Promise<void> {
  await transaction.query(
    `INSERT INTO security_events
       (id,principal_type,principal_id,session_id,event_type,success,metadata,created_at)
     VALUES ($1,'ADMIN',$2,$3,$4,true,$5::jsonb,$6)`,
    [
      randomUUID(),
      context.actorId,
      context.sessionId,
      input.eventType,
      JSON.stringify({
        actorRole: context.actorRole,
        target: { type: input.targetType, id: input.targetId },
        reason: input.reason,
        before: input.before,
        after: input.after,
        requestId: context.requestId,
        correlationId: context.correlationId,
      }),
      input.occurredAt,
    ],
  );
  // O-02: the same transaction also writes the single append-only admin audit trail.
  await recordAdminAuditEvent(transaction, {
    targetId: input.targetId,
    targetType: input.targetType,
    before: input.before,
    after: auditAfter(input.after, input.reason),
    actor: { id: context.actorId, role: context.actorRole },
  });
}

function auditRole(role: string): "ADMIN" | "SUPER_ADMIN" {
  return role === "SUPER_ADMIN" ? "SUPER_ADMIN" : "ADMIN";
}

/** The operator's reason travels with the resulting state in the audit trail's `after`. */
export function auditAfter(after: unknown, reason: string | null | undefined): unknown {
  const state =
    typeof after === "object" && after !== null && !Array.isArray(after)
      ? (after as Record<string, unknown>)
      : after === undefined || after === null
        ? {}
        : { result: after };
  return reason === undefined || reason === null ? state : { ...state, reason };
}

@Injectable()
export class AdminGovernanceService {
  private readonly config = loadApiConfig();

  constructor(
    @Inject(RuntimeClients) private readonly clients: RuntimeClients,
    @Inject(AUTH_TOKEN_DELIVERY) private readonly tokenDelivery: AuthTokenDeliveryPort,
  ) {}

  async listAudit(filters: AuditFilters) {
    const values: unknown[] = [];
    const clauses = ["event.principal_type='ADMIN'"];
    const add = (clause: string, value: unknown) => {
      values.push(value);
      clauses.push(clause.replace("?", `$${values.length}`));
    };
    if (filters.actor !== undefined) {
      values.push(filters.actor, filters.actor.toLowerCase(), filters.actor);
      clauses.push(
        `(event.principal_id::text=$${values.length - 2}
          OR identity.email_normalized ILIKE '%' || $${values.length - 1} || '%'
          OR identity.display_name ILIKE '%' || $${values.length} || '%')`,
      );
    }
    if (filters.action !== undefined) add("event.event_type ILIKE '%' || ? || '%'", filters.action);
    if (filters.entityType !== undefined)
      add("event.metadata #>> '{target,type}' = ?", filters.entityType);
    if (filters.entityId !== undefined)
      add("event.metadata #>> '{target,id}' = ?", filters.entityId);
    if (filters.from !== undefined) add("event.created_at >= ?", filters.from);
    if (filters.to !== undefined) add("event.created_at <= ?", filters.to);
    if (filters.requestId !== undefined) {
      values.push(filters.requestId, filters.requestId);
      clauses.push(
        `(event.metadata->>'requestId'=$${values.length - 1}
          OR event.metadata->>'correlationId'=$${values.length})`,
      );
    }
    values.push(filters.limit + 1, filters.offset);
    const result = await this.clients.database.query<AuditRow>(
      `SELECT event.id,event.principal_type,event.principal_id,event.session_id,event.event_type,
              event.success,event.metadata,event.created_at,identity.email_original AS actor_email,
              identity.display_name AS actor_name,identity.role AS actor_role
         FROM security_events event
         LEFT JOIN admin_identities identity ON identity.id=event.principal_id
        WHERE ${clauses.join(" AND ")}
        ORDER BY event.created_at DESC,event.id DESC
        LIMIT $${values.length - 1} OFFSET $${values.length}`,
      values,
    );
    const hasMore = result.rows.length > filters.limit;
    return Object.freeze({
      items: Object.freeze(result.rows.slice(0, filters.limit).map((row) => this.auditItem(row))),
      pagination: Object.freeze({ limit: filters.limit, offset: filters.offset, hasMore }),
    });
  }

  async auditDetail(id: string) {
    const result = await this.clients.database.query<AuditRow>(
      `SELECT event.id,event.principal_type,event.principal_id,event.session_id,event.event_type,
              event.success,event.metadata,event.created_at,identity.email_original AS actor_email,
              identity.display_name AS actor_name,identity.role AS actor_role
         FROM security_events event
         LEFT JOIN admin_identities identity ON identity.id=event.principal_id
        WHERE event.id=$1 AND event.principal_type='ADMIN'`,
      [id],
    );
    const row = result.rows[0];
    if (row === undefined)
      throw new AdminGovernanceError("AUDIT_EVENT_NOT_FOUND", "Audit event not found");
    return this.auditItem(row);
  }

  private auditItem(row: AuditRow) {
    const metadata = object(row.metadata);
    const target = object(metadata["target"]);
    return Object.freeze({
      id: row.id,
      actor: Object.freeze({
        id: row.principal_id,
        email: row.actor_email,
        displayName: row.actor_name,
        role: typeof metadata["actorRole"] === "string" ? metadata["actorRole"] : row.actor_role,
      }),
      sessionId: row.session_id,
      action: row.event_type,
      target: Object.freeze({
        type: typeof target["type"] === "string" ? target["type"] : null,
        id: typeof target["id"] === "string" ? target["id"] : null,
      }),
      reason: typeof metadata["reason"] === "string" ? metadata["reason"] : null,
      before: metadata["before"] ?? null,
      after: metadata["after"] ?? null,
      requestId: typeof metadata["requestId"] === "string" ? metadata["requestId"] : null,
      correlationId:
        typeof metadata["correlationId"] === "string" ? metadata["correlationId"] : null,
      success: row.success,
      timestamp: row.created_at.toISOString(),
    });
  }

  async listAdmins(filters: AdminListFilters) {
    const values: unknown[] = [];
    const clauses = ["true"];
    const add = (clause: string, value: unknown) => {
      values.push(value);
      clauses.push(clause.replace("?", `$${values.length}`));
    };
    if (filters.query !== undefined) {
      values.push(filters.query.toLowerCase(), filters.query);
      clauses.push(
        `(identity.email_normalized ILIKE '%' || $${values.length - 1} || '%'
          OR identity.display_name ILIKE '%' || $${values.length} || '%')`,
      );
    }
    if (filters.role !== undefined) add("identity.role=?", filters.role);
    if (filters.status !== undefined) add("identity.status=?", filters.status);
    values.push(filters.limit + 1, filters.offset);
    const result = await this.clients.database.query<AdminRow>(
      `SELECT identity.* FROM admin_identities identity
        WHERE ${clauses.join(" AND ")}
        ORDER BY identity.created_at DESC,identity.id DESC
        LIMIT $${values.length - 1} OFFSET $${values.length}`,
      values,
    );
    const rows = result.rows.slice(0, filters.limit);
    const permissions = await this.permissionsFor(rows.map((row) => row.id));
    return Object.freeze({
      items: Object.freeze(rows.map((row) => adminSummary(row, permissions.get(row.id) ?? []))),
      pagination: Object.freeze({
        limit: filters.limit,
        offset: filters.offset,
        hasMore: result.rows.length > filters.limit,
      }),
    });
  }

  async adminDetail(id: string) {
    const result = await this.clients.database.query<AdminRow>(
      "SELECT * FROM admin_identities WHERE id=$1",
      [id],
    );
    const row = result.rows[0];
    if (row === undefined)
      throw new AdminGovernanceError("ADMIN_IDENTITY_NOT_FOUND", "Admin identity not found");
    const permissions = (await this.permissionsFor([id])).get(id) ?? [];
    const sessions = await this.clients.database.query<QueryResultRow>(
      `SELECT id,device_id,user_agent,created_ip::text,last_ip::text,created_at,last_active_at,
              expires_at,idle_expires_at,revoked_at,revoke_reason
         FROM admin_sessions WHERE admin_id=$1 ORDER BY last_active_at DESC LIMIT 50`,
      [id],
    );
    return Object.freeze({
      ...adminSummary(row, permissions),
      sessions: Object.freeze(sessions.rows.map((session) => Object.freeze({ ...session }))),
    });
  }

  private async permissionsFor(ids: readonly string[]): Promise<Map<string, string[]>> {
    const mapped = new Map<string, string[]>();
    if (ids.length === 0) return mapped;
    const result = await this.clients.database.query<
      { admin_id: string; permission_key: string } & QueryResultRow
    >(
      "SELECT admin_id,permission_key FROM admin_permissions WHERE admin_id=ANY($1::uuid[]) ORDER BY permission_key",
      [ids],
    );
    for (const row of result.rows) {
      const current = mapped.get(row.admin_id) ?? [];
      current.push(row.permission_key);
      mapped.set(row.admin_id, current);
    }
    return mapped;
  }

  async createAdmin(context: AdminActionContext, input: CreateAdminInput) {
    const now = new Date();
    const adminId = randomUUID();
    const invitationId = randomUUID();
    const invitationSecret = randomSecret();
    const placeholderHash = await hashPassword(randomSecret(), this.config.auth.argon2);
    await withTransaction(this.clients.database.pool, async (transaction) => {
      await transaction.query(
        `INSERT INTO admin_identities
           (id,email_normalized,email_original,display_name,role,status,token_version,
            two_factor_enabled,created_at,updated_at,version)
         VALUES ($1,$2,$3,$4,$5,'INVITED',1,false,$6,$6,0)`,
        [adminId, input.email.toLowerCase(), input.email, input.displayName, input.role, now],
      );
      await transaction.query(
        `INSERT INTO admin_credentials
           (admin_id,password_hash,password_changed_at,created_at,updated_at)
         VALUES ($1,$2,$3,$3,$3)`,
        [adminId, placeholderHash, now],
      );
      for (const permission of new Set(input.permissions)) {
        await transaction.query(
          `INSERT INTO admin_permissions (admin_id,permission_key,granted_at,granted_by_admin_id)
           VALUES ($1,$2,$3,$4)`,
          [adminId, permission, now, context.actorId],
        );
      }
      const expiresAt = new Date(now.getTime() + 72 * 60 * 60 * 1000);
      await transaction.query(
        `INSERT INTO admin_invitations
           (id,admin_id,token_hash,created_by_admin_id,created_at,expires_at)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [invitationId, adminId, secretHash(invitationSecret), context.actorId, now, expiresAt],
      );
      await transaction.query(
        `INSERT INTO outbox_messages
           (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,attempt_count)
         VALUES ($1,'AdminInvitationRequested','AdminIdentity',$2,$3::jsonb,$4,$4,0)`,
        [
          randomUUID(),
          adminId,
          JSON.stringify({
            adminId,
            tokenId: invitationId,
            encryptedMessage: this.tokenDelivery.prepare({
              kind: "ADMIN_INVITATION",
              recipientEmail: input.email.toLowerCase(),
              secret: invitationSecret,
              expiresAt,
            }),
          }),
          now,
        ],
      );
      const after = {
        id: adminId,
        email: input.email,
        displayName: input.displayName,
        role: input.role,
        status: "INVITED",
        permissions: input.permissions,
        twoFactorEnabled: false,
      };
      await audit(transaction, context, {
        eventType: "ADMIN_CREATED",
        targetType: "ADMIN_IDENTITY",
        targetId: adminId,
        reason: input.reason,
        before: null,
        after,
        occurredAt: now,
      });
    });
    return Object.freeze({ adminId, status: "INVITED", invitationQueued: true });
  }

  async changeAccess(context: AdminActionContext, targetId: string, input: ChangeAdminAccessInput) {
    if (targetId === context.actorId) {
      throw new AdminGovernanceError(
        "ADMIN_SELF_ACCESS_CHANGE_DENIED",
        "Administrators cannot change their own role or permissions",
      );
    }
    return withTransaction(this.clients.database.pool, async (transaction) => {
      await this.lockSuperAdminPolicy(transaction);
      const before = await this.lockAdmin(transaction, targetId);
      const beforePermissions = await this.transactionPermissions(transaction, targetId);
      if (
        before.role === "SUPER_ADMIN" &&
        before.status === "ACTIVE" &&
        input.role !== "SUPER_ADMIN"
      ) {
        await this.assertAnotherActiveSuperAdmin(transaction, targetId);
      }
      const now = new Date();
      await transaction.query(
        `UPDATE admin_identities SET role=$2,token_version=token_version+1,updated_at=$3,version=version+1
          WHERE id=$1`,
        [targetId, input.role, now],
      );
      await transaction.query("DELETE FROM admin_permissions WHERE admin_id=$1", [targetId]);
      for (const permission of new Set(input.permissions)) {
        await transaction.query(
          `INSERT INTO admin_permissions (admin_id,permission_key,granted_at,granted_by_admin_id)
           VALUES ($1,$2,$3,$4)`,
          [targetId, permission, now, context.actorId],
        );
      }
      await this.revokeAllSessions(transaction, targetId, now, "ADMIN_ACCESS_CHANGED");
      const updated = await this.lockAdmin(transaction, targetId);
      const afterPermissions = await this.transactionPermissions(transaction, targetId);
      await audit(transaction, context, {
        eventType: "ADMIN_ROLE_CHANGED",
        targetType: "ADMIN_IDENTITY",
        targetId,
        reason: input.reason,
        before: safeAdminState(before, beforePermissions),
        after: safeAdminState(updated, afterPermissions),
        occurredAt: now,
      });
      return adminSummary(updated, afterPermissions);
    });
  }

  async disableAdmin(context: AdminActionContext, targetId: string, input: AdminReasonInput) {
    return this.changeStatus(context, targetId, input.reason, "SUSPENDED", "ADMIN_DISABLED");
  }

  async enableAdmin(context: AdminActionContext, targetId: string, input: AdminReasonInput) {
    return this.changeStatus(context, targetId, input.reason, "ACTIVE", "ADMIN_ENABLED");
  }

  private async changeStatus(
    context: AdminActionContext,
    targetId: string,
    reason: string,
    status: "ACTIVE" | "SUSPENDED",
    eventType: "ADMIN_ENABLED" | "ADMIN_DISABLED",
  ) {
    return withTransaction(this.clients.database.pool, async (transaction) => {
      await this.lockSuperAdminPolicy(transaction);
      const before = await this.lockAdmin(transaction, targetId);
      const permissions = await this.transactionPermissions(transaction, targetId);
      if (status === "SUSPENDED" && before.role === "SUPER_ADMIN" && before.status === "ACTIVE") {
        await this.assertAnotherActiveSuperAdmin(transaction, targetId);
      }
      if (status === "ACTIVE" && !before.two_factor_enabled) {
        throw new AdminGovernanceError(
          "ADMIN_ONBOARDING_INCOMPLETE",
          "Admin onboarding and two-factor setup must be complete before enabling access",
        );
      }
      const now = new Date();
      await transaction.query(
        `UPDATE admin_identities SET status=$2,token_version=token_version+1,
                updated_at=$3,version=version+1 WHERE id=$1`,
        [targetId, status, now],
      );
      if (status === "SUSPENDED") {
        await this.revokeAllSessions(transaction, targetId, now, "ADMIN_DISABLED");
      }
      const updated = await this.lockAdmin(transaction, targetId);
      await audit(transaction, context, {
        eventType,
        targetType: "ADMIN_IDENTITY",
        targetId,
        reason,
        before: safeAdminState(before, permissions),
        after: safeAdminState(updated, permissions),
        occurredAt: now,
      });
      return adminSummary(updated, permissions);
    });
  }

  async revokeAdminSessions(
    context: AdminActionContext,
    targetId: string,
    input: AdminReasonInput,
  ) {
    return withTransaction(this.clients.database.pool, async (transaction) => {
      const before = await this.lockAdmin(transaction, targetId);
      const now = new Date();
      const revoked = await this.revokeAllSessions(transaction, targetId, now, "ADMIN_REVOKED_ALL");
      await transaction.query(
        `UPDATE admin_identities SET token_version=token_version+1,updated_at=$2,version=version+1
          WHERE id=$1`,
        [targetId, now],
      );
      const updated = await this.lockAdmin(transaction, targetId);
      await audit(transaction, context, {
        eventType: "ADMIN_SESSIONS_REVOKED",
        targetType: "ADMIN_IDENTITY",
        targetId,
        reason: input.reason,
        before: { tokenVersion: before.token_version, activeSessions: revoked },
        after: { tokenVersion: updated.token_version, activeSessions: 0 },
        occurredAt: now,
      });
      return Object.freeze({ adminId: targetId, revokedSessions: revoked });
    });
  }

  private async lockAdmin(transaction: DatabaseTransaction, id: string): Promise<AdminRow> {
    const result = await transaction.query<AdminRow>(
      "SELECT * FROM admin_identities WHERE id=$1 FOR UPDATE",
      [id],
    );
    const row = result.rows[0];
    if (row === undefined)
      throw new AdminGovernanceError("ADMIN_IDENTITY_NOT_FOUND", "Admin identity not found");
    return row;
  }

  private async transactionPermissions(transaction: DatabaseTransaction, id: string) {
    const result = await transaction.query<{ permission_key: string } & QueryResultRow>(
      "SELECT permission_key FROM admin_permissions WHERE admin_id=$1 ORDER BY permission_key",
      [id],
    );
    return result.rows.map((row) => row.permission_key);
  }

  private async lockSuperAdminPolicy(transaction: DatabaseTransaction) {
    await transaction.query(
      "SELECT pg_advisory_xact_lock(hashtext('admin-super-admin-lockout'))",
      [],
    );
  }

  private async assertAnotherActiveSuperAdmin(
    transaction: DatabaseTransaction,
    excludedId: string,
  ) {
    const result = await transaction.query(
      `SELECT 1 FROM admin_identities
        WHERE role='SUPER_ADMIN' AND status='ACTIVE' AND id<>$1 LIMIT 1`,
      [excludedId],
    );
    if (result.rowCount !== 1) {
      throw new AdminGovernanceError(
        "LAST_ACTIVE_SUPER_ADMIN",
        "The final active Super Admin cannot be disabled or demoted",
      );
    }
  }

  private async revokeAllSessions(
    transaction: DatabaseTransaction,
    adminId: string,
    now: Date,
    reason: string,
  ): Promise<number> {
    const result = await transaction.query(
      `UPDATE admin_sessions SET revoked_at=$2,revoke_reason=$3,version=version+1
        WHERE admin_id=$1 AND revoked_at IS NULL`,
      [adminId, now, reason],
    );
    return result.rowCount ?? 0;
  }

  async setupInvitation(input: InvitationSetupInput) {
    const hash = secretHash(input.token);
    const result = await this.clients.database.query<InvitationRow>(
      `SELECT invitation.*,identity.email_original,identity.status,identity.role AS admin_role
         FROM admin_invitations invitation
         JOIN admin_identities identity ON identity.id=invitation.admin_id
        WHERE invitation.token_hash=$1 AND invitation.consumed_at IS NULL
          AND invitation.expires_at>CURRENT_TIMESTAMP AND identity.status='INVITED'`,
      [hash],
    );
    const invitation = result.rows[0];
    if (invitation === undefined) {
      throw new AdminGovernanceError("ADMIN_INVITATION_INVALID", "Admin invitation is invalid");
    }
    const secret =
      invitation.totp_secret_encrypted === null
        ? generateSecret({ length: 20 })
        : decryptTotpSecret(
            invitation.totp_secret_encrypted,
            this.config.auth.admin.totpEncryptionKey,
          );
    const newlyEnrolled = invitation.totp_secret_encrypted === null;
    // O-02: the (unauthenticated, invitation-token) enrolment step is attributed to the invited
    // admin. The generated TOTP secret is never part of the audit event.
    await withTransaction(this.clients.database.pool, async (transaction) => {
      if (newlyEnrolled) {
        await transaction.query(
          `UPDATE admin_invitations SET totp_secret_encrypted=$2
            WHERE id=$1 AND totp_secret_encrypted IS NULL AND consumed_at IS NULL`,
          [invitation.id, encryptTotpSecret(secret, this.config.auth.admin.totpEncryptionKey)],
        );
      }
      await recordAdminAuditEvent(transaction, {
        targetId: invitation.admin_id,
        after: { totpEnrollmentStarted: true, newSecret: newlyEnrolled },
        actor: { id: invitation.admin_id, role: auditRole(invitation.admin_role) },
      });
    });
    return Object.freeze({
      email: invitation.email_original,
      totpSecret: secret,
      otpAuthUri: generateURI({
        issuer: "Prop Venturas Admin",
        label: invitation.email_original,
        secret,
      }),
      expiresAt: invitation.expires_at.toISOString(),
    });
  }

  async completeInvitation(input: InvitationCompleteInput) {
    const invitationResult = await this.clients.database.query<InvitationRow>(
      `SELECT invitation.*,identity.email_original,identity.status,identity.role AS admin_role
         FROM admin_invitations invitation
         JOIN admin_identities identity ON identity.id=invitation.admin_id
        WHERE invitation.token_hash=$1 AND invitation.consumed_at IS NULL
          AND invitation.expires_at>CURRENT_TIMESTAMP AND identity.status='INVITED'`,
      [secretHash(input.token)],
    );
    const invitation = invitationResult.rows[0];
    if (invitation === undefined || invitation.totp_secret_encrypted === null) {
      throw new AdminGovernanceError("ADMIN_INVITATION_INVALID", "Admin invitation is invalid");
    }
    const secret = decryptTotpSecret(
      invitation.totp_secret_encrypted,
      this.config.auth.admin.totpEncryptionKey,
    );
    const verification = await verifyTotp({
      secret,
      token: input.totpCode,
      digits: 6,
      period: this.config.auth.admin.totpPeriodSeconds,
    });
    if (!verification.valid) {
      throw new AdminGovernanceError(
        "ADMIN_INVITATION_TOTP_INVALID",
        "Authenticator code is invalid",
      );
    }
    const passwordHash = await hashPassword(input.password, this.config.auth.argon2);
    const recoveryCodes = Array.from({ length: 10 }, () => randomSecret());
    const now = new Date();
    await withTransaction(this.clients.database.pool, async (transaction) => {
      const locked = await transaction.query<InvitationRow>(
        `SELECT invitation.*,identity.email_original,identity.status,identity.role AS admin_role
           FROM admin_invitations invitation
           JOIN admin_identities identity ON identity.id=invitation.admin_id
          WHERE invitation.id=$1 AND invitation.token_hash=$2 AND invitation.consumed_at IS NULL
            AND invitation.expires_at>$3 AND identity.status='INVITED'
          FOR UPDATE OF invitation,identity`,
        [invitation.id, secretHash(input.token), now],
      );
      if (locked.rowCount !== 1) {
        throw new AdminGovernanceError("ADMIN_INVITATION_INVALID", "Admin invitation is invalid");
      }
      await transaction.query(
        `UPDATE admin_credentials SET password_hash=$2,password_changed_at=$3,
                updated_at=$3 WHERE admin_id=$1`,
        [invitation.admin_id, passwordHash, now],
      );
      await transaction.query(
        `UPDATE admin_identities SET status='ACTIVE',two_factor_enabled=true,
                totp_secret_encrypted=$2,updated_at=$3,version=version+1 WHERE id=$1`,
        [invitation.admin_id, invitation.totp_secret_encrypted, now],
      );
      for (const code of recoveryCodes) {
        await transaction.query(
          `INSERT INTO admin_totp_recovery_codes (id,admin_id,code_hash,created_at)
           VALUES ($1,$2,$3,$4)`,
          [randomUUID(), invitation.admin_id, secretHash(code), now],
        );
      }
      await transaction.query("UPDATE admin_invitations SET consumed_at=$2 WHERE id=$1", [
        invitation.id,
        now,
      ]);
      await transaction.query(
        `INSERT INTO security_events
           (id,principal_type,principal_id,event_type,success,metadata,created_at)
         VALUES ($1,'ADMIN',$2,'ADMIN_INVITATION_ACCEPTED',true,$3::jsonb,$4)`,
        [
          randomUUID(),
          invitation.admin_id,
          JSON.stringify({ target: { type: "ADMIN_IDENTITY", id: invitation.admin_id } }),
          now,
        ],
      );
      // Password, TOTP secret and recovery codes are deliberately absent from the event.
      await recordAdminAuditEvent(transaction, {
        targetId: invitation.admin_id,
        before: { status: "INVITED" },
        after: {
          status: "ACTIVE",
          twoFactorEnabled: true,
          recoveryCodesIssued: recoveryCodes.length,
        },
        actor: { id: invitation.admin_id, role: auditRole(invitation.admin_role) },
      });
    });
    return Object.freeze({ activated: true, recoveryCodes: Object.freeze(recoveryCodes) });
  }

  async listGovernance(filters: GovernanceFilters) {
    const values: unknown[] = [];
    const where = filters.status === undefined ? "" : "WHERE request.status=$1";
    if (filters.status !== undefined) values.push(filters.status);
    values.push(filters.limit + 1, filters.offset);
    const result = await this.clients.database.query<GovernanceRow>(
      `SELECT request.*,requester.display_name AS requester_name,
              approver.display_name AS approver_name
         FROM admin_governance_requests request
         JOIN admin_identities requester ON requester.id=request.requester_admin_id
         LEFT JOIN admin_identities approver ON approver.id=request.approver_admin_id
         ${where}
        ORDER BY request.created_at DESC,request.id DESC
        LIMIT $${values.length - 1} OFFSET $${values.length}`,
      values,
    );
    return Object.freeze({
      items: Object.freeze(
        result.rows.slice(0, filters.limit).map((row) => this.governanceItem(row)),
      ),
      pagination: Object.freeze({
        limit: filters.limit,
        offset: filters.offset,
        hasMore: result.rows.length > filters.limit,
      }),
    });
  }

  async requestGovernance(context: AdminActionContext, input: GovernanceRequestInput) {
    const now = new Date();
    const id = randomUUID();
    await withTransaction(this.clients.database.pool, async (transaction) => {
      await transaction.query(
        `INSERT INTO admin_governance_requests
           (id,requester_admin_id,action_type,target_type,target_id,reason,payload,status,
            execution_status,created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,'REQUESTED','NOT_STARTED',$8)`,
        [
          id,
          context.actorId,
          input.actionType,
          input.targetType,
          input.targetId,
          input.reason,
          JSON.stringify(
            input.actionType === "FORCE_SET_BALANCE"
              ? { targetBalance: decimalToString(decimalFromString(input.payload.targetBalance)) }
              : input.payload,
          ),
          now,
        ],
      );
      await audit(transaction, context, {
        eventType: "GOVERNANCE_REQUESTED",
        targetType: "GOVERNANCE_REQUEST",
        targetId: id,
        reason: input.reason,
        before: null,
        after: {
          actionType: input.actionType,
          status: "REQUESTED",
          executionStatus: "NOT_STARTED",
        },
        occurredAt: now,
      });
    });
    return Object.freeze({ id, status: "REQUESTED", executionStatus: "NOT_STARTED" });
  }

  async decideGovernance(
    context: AdminActionContext,
    requestId: string,
    input: GovernanceDecisionInput,
  ) {
    return withTransaction(this.clients.database.pool, async (transaction) => {
      const result = await transaction.query<GovernanceRow>(
        `SELECT request.*,requester.display_name AS requester_name,NULL::text AS approver_name
           FROM admin_governance_requests request
           JOIN admin_identities requester ON requester.id=request.requester_admin_id
          WHERE request.id=$1 FOR UPDATE OF request`,
        [requestId],
      );
      const request = result.rows[0];
      if (request === undefined) {
        throw new AdminGovernanceError(
          "GOVERNANCE_REQUEST_NOT_FOUND",
          "Governance request not found",
        );
      }
      if (request.status !== "REQUESTED") {
        throw new AdminGovernanceError(
          "GOVERNANCE_REQUEST_DECIDED",
          "Governance request is already decided",
        );
      }
      if (request.requester_admin_id === context.actorId) {
        throw new AdminGovernanceError(
          "GOVERNANCE_SELF_APPROVAL_DENIED",
          "The requester cannot decide their own governance request",
        );
      }
      const now = new Date();
      const executionStatus = input.decision === "APPROVED" ? "AWAITING_EXECUTION" : "NOT_STARTED";
      await transaction.query(
        `UPDATE admin_governance_requests
            SET status=$2,approver_admin_id=$3,decision_reason=$4,decision_at=$5,
                execution_status=$6 WHERE id=$1`,
        [requestId, input.decision, context.actorId, input.reason, now, executionStatus],
      );
      await audit(transaction, context, {
        eventType: input.decision === "APPROVED" ? "GOVERNANCE_APPROVED" : "GOVERNANCE_REJECTED",
        targetType: "GOVERNANCE_REQUEST",
        targetId: requestId,
        reason: input.reason,
        before: { status: "REQUESTED", executionStatus: request.execution_status },
        after: { status: input.decision, executionStatus },
        occurredAt: now,
      });
      return Object.freeze({ id: requestId, status: input.decision, executionStatus });
    });
  }

  private governanceItem(row: GovernanceRow) {
    return Object.freeze({
      id: row.id,
      requester: Object.freeze({ id: row.requester_admin_id, displayName: row.requester_name }),
      actionType: row.action_type,
      target: Object.freeze({ type: row.target_type, id: row.target_id }),
      reason: row.reason,
      payload: object(row.payload),
      status: row.status,
      executionStatus: row.execution_status,
      createdAt: row.created_at.toISOString(),
      approver:
        row.approver_admin_id === null
          ? null
          : Object.freeze({ id: row.approver_admin_id, displayName: row.approver_name }),
      decisionReason: row.decision_reason,
      decisionAt: iso(row.decision_at),
    });
  }
}
