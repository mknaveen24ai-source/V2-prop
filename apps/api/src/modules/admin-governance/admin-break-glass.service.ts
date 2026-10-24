import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { withTransaction, type QueryResultRow } from "@propfirm/database";
import { recordAdminAuditEvent } from "../../platform/audit/index.js";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { audit, type AdminActionContext } from "./admin-governance.service.js";

const DURATION_MS = 15 * 60 * 1000;

interface BreakGlassRow extends QueryResultRow {
  id: string;
  admin_id: string;
  admin_session_id: string;
  reason: string;
  activated_at: Date;
  expires_at: Date;
  revoked_at: Date | null;
  request_id: string;
  correlation_id: string | null;
  display_name: string;
  device_id: string | null;
}

export class BreakGlassError extends Error {
  override readonly name = "BreakGlassError";
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function view(row: BreakGlassRow, now = new Date()) {
  return Object.freeze({
    breakGlassId: row.id,
    adminId: row.admin_id,
    activatedBy: row.display_name,
    reason: row.reason,
    activatedAt: row.activated_at.toISOString(),
    expiresAt: row.expires_at.toISOString(),
    revokedAt: row.revoked_at?.toISOString() ?? null,
    requestId: row.request_id,
    deviceId: row.device_id,
    status: row.revoked_at !== null ? "REVOKED" : row.expires_at <= now ? "EXPIRED" : "ACTIVE",
  });
}

@Injectable()
export class AdminBreakGlassService {
  constructor(@Inject(RuntimeClients) private readonly clients: RuntimeClients) {}

  async status(context: AdminActionContext) {
    const result = await this.clients.database.query<BreakGlassRow>(
      `SELECT elevation.*,identity.display_name,session.device_id
         FROM admin_break_glass_sessions elevation
         JOIN admin_identities identity ON identity.id=elevation.admin_id
         JOIN admin_sessions session ON session.id=elevation.admin_session_id
        WHERE elevation.admin_id=$1 AND elevation.admin_session_id=$2
        ORDER BY elevation.activated_at DESC LIMIT 1`,
      [context.actorId, context.sessionId],
    );
    return result.rows[0] === undefined
      ? Object.freeze({ status: "INACTIVE" })
      : view(result.rows[0]);
  }

  async activate(context: AdminActionContext, reason: string) {
    return withTransaction(this.clients.database.pool, async (transaction) => {
      const now = new Date();
      const session = await transaction.query<BreakGlassRow>(
        `SELECT session.id AS admin_session_id,identity.id AS admin_id,
                identity.display_name,session.device_id
           FROM admin_sessions session
           JOIN admin_identities identity ON identity.id=session.admin_id
          WHERE session.id=$1 AND identity.id=$2 AND identity.role='SUPER_ADMIN'
            AND identity.status='ACTIVE' AND session.revoked_at IS NULL
            AND session.expires_at>$3 AND session.idle_expires_at>$3
          FOR UPDATE OF session`,
        [context.sessionId, context.actorId, now],
      );
      if (session.rowCount !== 1)
        throw new BreakGlassError("BREAK_GLASS_SESSION_INVALID", "Admin session is invalid");
      const existing = await transaction.query<BreakGlassRow>(
        `SELECT elevation.*,identity.display_name,session.device_id
           FROM admin_break_glass_sessions elevation
           JOIN admin_identities identity ON identity.id=elevation.admin_id
           JOIN admin_sessions session ON session.id=elevation.admin_session_id
          WHERE elevation.admin_session_id=$1 AND elevation.revoked_at IS NULL
            AND elevation.expires_at>$2 ORDER BY elevation.activated_at DESC LIMIT 1`,
        [context.sessionId, now],
      );
      if (existing.rows[0] !== undefined) {
        throw new BreakGlassError(
          "BREAK_GLASS_ALREADY_ACTIVE",
          "Revoke the current elevation before activating another",
        );
      }
      const id = randomUUID();
      const expiresAt = new Date(now.getTime() + DURATION_MS);
      await transaction.query(
        `INSERT INTO admin_break_glass_sessions
           (id,admin_id,admin_session_id,reason,request_id,correlation_id,activated_at,expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          id,
          context.actorId,
          context.sessionId,
          reason,
          context.requestId,
          context.correlationId,
          now,
          expiresAt,
        ],
      );
      await audit(transaction, context, {
        eventType: "BREAK_GLASS_ACTIVATED",
        targetType: "BREAK_GLASS_SESSION",
        targetId: id,
        reason,
        before: null,
        after: { status: "ACTIVE", expiresAt: expiresAt.toISOString() },
        occurredAt: now,
      });
      return Object.freeze({
        breakGlassId: id,
        adminId: context.actorId,
        activatedBy: session.rows[0]!.display_name,
        reason,
        activatedAt: now.toISOString(),
        expiresAt: expiresAt.toISOString(),
        revokedAt: null,
        requestId: context.requestId,
        deviceId: session.rows[0]!.device_id,
        status: "ACTIVE" as const,
      });
    });
  }

  async requireActive(context: AdminActionContext): Promise<string> {
    const result = await this.clients.database.query<BreakGlassRow>(
      `SELECT elevation.* FROM admin_break_glass_sessions elevation
         JOIN admin_sessions session ON session.id=elevation.admin_session_id
         JOIN admin_identities identity ON identity.id=elevation.admin_id
        WHERE elevation.admin_id=$1 AND elevation.admin_session_id=$2
          AND elevation.revoked_at IS NULL AND elevation.expires_at>CURRENT_TIMESTAMP
          AND session.revoked_at IS NULL AND session.expires_at>CURRENT_TIMESTAMP
          AND session.idle_expires_at>CURRENT_TIMESTAMP AND identity.role='SUPER_ADMIN'
          AND identity.status='ACTIVE' AND session.token_version=identity.token_version
        ORDER BY elevation.activated_at DESC LIMIT 1`,
      [context.actorId, context.sessionId],
    );
    if (result.rows[0] === undefined)
      throw new BreakGlassError("BREAK_GLASS_REQUIRED", "Active break-glass elevation is required");
    return result.rows[0].id;
  }

  async revoke(context: AdminActionContext, reason: string) {
    return withTransaction(this.clients.database.pool, async (transaction) => {
      const now = new Date();
      const result = await transaction.query<BreakGlassRow>(
        `UPDATE admin_break_glass_sessions SET revoked_at=$3
          WHERE id=(SELECT id FROM admin_break_glass_sessions
                     WHERE admin_id=$1 AND admin_session_id=$2 AND revoked_at IS NULL
                       AND expires_at>$3 ORDER BY activated_at DESC LIMIT 1 FOR UPDATE)
          RETURNING *`,
        [context.actorId, context.sessionId, now],
      );
      const row = result.rows[0];
      if (row === undefined)
        throw new BreakGlassError("BREAK_GLASS_REQUIRED", "No active elevation exists");
      await audit(transaction, context, {
        eventType: "BREAK_GLASS_REVOKED",
        targetType: "BREAK_GLASS_SESSION",
        targetId: row.id,
        reason,
        before: { status: "ACTIVE" },
        after: { status: "REVOKED" },
        occurredAt: now,
      });
      return Object.freeze({
        breakGlassId: row.id,
        status: "REVOKED" as const,
        revokedAt: now.toISOString(),
      });
    });
  }

  async orderHaltStatus() {
    const result = await this.clients.database.query<
      {
        halted: boolean;
        changed_at: Date;
        reason: string | null;
      } & QueryResultRow
    >("SELECT halted,changed_at,reason FROM global_order_halt WHERE id=1", []);
    const row = result.rows[0];
    if (row === undefined)
      throw new BreakGlassError("ORDER_HALT_UNAVAILABLE", "Order halt state is unavailable");
    return Object.freeze({
      halted: row.halted,
      changedAt: row.changed_at.toISOString(),
      reason: row.reason,
    });
  }

  async setOrderHalt(
    context: AdminActionContext,
    input: { halted: boolean; reason: string; idempotencyKey: string },
  ) {
    return withTransaction(this.clients.database.pool, async (transaction) => {
      const payload = { halted: input.halted, reason: input.reason };
      const before = await transaction.query<{ halted: boolean } & QueryResultRow>(
        "SELECT halted FROM global_order_halt WHERE id=1 FOR UPDATE",
        [],
      );
      if (before.rows[0] === undefined)
        throw new BreakGlassError("ORDER_HALT_UNAVAILABLE", "Order halt state is unavailable");
      const previous = await transaction.query<
        {
          action_type: string;
          payload: unknown;
          result: unknown;
        } & QueryResultRow
      >(
        "SELECT action_type,payload,result FROM admin_operational_actions WHERE idempotency_key=$1",
        [input.idempotencyKey],
      );
      if (previous.rows[0] !== undefined) {
        if (
          previous.rows[0].action_type !== "GLOBAL_NEW_ORDER_HALT" ||
          JSON.stringify(previous.rows[0].payload) !== JSON.stringify(payload)
        )
          throw new BreakGlassError(
            "IDEMPOTENCY_KEY_CONFLICT",
            "Idempotency key already used for another action",
          );
        await recordAdminAuditEvent(transaction, {
          targetId: "1",
          after: { halted: input.halted, idempotentReplay: true, reason: input.reason },
          actor: { id: context.actorId, role: context.actorRole },
        });
        return previous.rows[0].result;
      }
      const elevation = await transaction.query<{ id: string } & QueryResultRow>(
        `SELECT id FROM admin_break_glass_sessions
          WHERE admin_id=$1 AND admin_session_id=$2 AND revoked_at IS NULL
            AND expires_at>CURRENT_TIMESTAMP ORDER BY activated_at DESC LIMIT 1 FOR SHARE`,
        [context.actorId, context.sessionId],
      );
      if (elevation.rows[0] === undefined)
        throw new BreakGlassError(
          "BREAK_GLASS_REQUIRED",
          "Active break-glass elevation is required",
        );
      const now = new Date();
      await transaction.query(
        `UPDATE global_order_halt SET halted=$1,changed_at=$2,changed_by_admin_id=$3,
                break_glass_id=$4,reason=$5,last_idempotency_key=$6 WHERE id=1`,
        [
          input.halted,
          now,
          context.actorId,
          elevation.rows[0].id,
          input.reason,
          input.idempotencyKey,
        ],
      );
      const result = { halted: input.halted, changedAt: now.toISOString(), reason: input.reason };
      await transaction.query(
        `INSERT INTO admin_operational_actions
           (idempotency_key,action_type,payload,result,created_at)
         VALUES ($1,'GLOBAL_NEW_ORDER_HALT',$2::jsonb,$3::jsonb,$4)`,
        [input.idempotencyKey, JSON.stringify(payload), JSON.stringify(result), now],
      );
      await audit(transaction, context, {
        eventType: input.halted ? "GLOBAL_ORDER_HALT_ENABLED" : "GLOBAL_ORDER_HALT_DISABLED",
        targetType: "GLOBAL_ORDER_HALT",
        targetId: "1",
        reason: input.reason,
        before: { halted: before.rows[0].halted },
        after: { halted: input.halted, breakGlassId: elevation.rows[0].id },
        occurredAt: now,
      });
      return Object.freeze(result);
    });
  }
}
