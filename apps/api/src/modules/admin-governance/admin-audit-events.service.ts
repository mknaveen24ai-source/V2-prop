import { Inject, Injectable } from "@nestjs/common";
import type { QueryResultRow } from "@propfirm/database";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { encodeAuditCursor, type AdminAuditEventFilters } from "./admin-audit-events.schemas.js";

interface AuditEventRow extends QueryResultRow {
  readonly id: string;
  readonly occurred_at_text: string;
  readonly surface: string;
  readonly actor_id: string | null;
  readonly actor_role: string;
  readonly actor_email: string | null;
  readonly actor_name: string | null;
  readonly action: string;
  readonly target_type: string;
  readonly target_id: string | null;
  readonly before: unknown;
  readonly after: unknown;
  readonly ip: string | null;
  readonly user_agent: string | null;
  readonly request_id: string;
  readonly recorded_in_transaction: boolean;
}

const MICROSECOND_UTC = `to_char(event.occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/** Read-only view of the single append-only administrative audit trail (O-02). */
@Injectable()
export class AdminAuditEventsService {
  constructor(@Inject(RuntimeClients) private readonly clients: RuntimeClients) {}

  async list(filters: AdminAuditEventFilters) {
    const values: unknown[] = [];
    const clauses: string[] = [];
    const add = (clause: string, value: unknown) => {
      values.push(value);
      clauses.push(clause.replace("?", `$${values.length}`));
    };
    if (filters.actorId !== undefined) add("event.actor_id = ?", filters.actorId);
    if (filters.action !== undefined) add("event.action = ?", filters.action);
    if (filters.targetType !== undefined) add("event.target_type = ?", filters.targetType);
    if (filters.targetId !== undefined) add("event.target_id = ?", filters.targetId);
    if (filters.requestId !== undefined) add("event.request_id = ?", filters.requestId);
    if (filters.from !== undefined) add("event.occurred_at >= ?", filters.from);
    if (filters.to !== undefined) add("event.occurred_at <= ?", filters.to);
    if (filters.cursor !== undefined) {
      values.push(filters.cursor.at, filters.cursor.id);
      clauses.push(
        `(event.occurred_at, event.id) < ($${values.length - 1}::timestamptz, $${values.length}::uuid)`,
      );
    }
    values.push(filters.limit + 1);
    const result = await this.clients.database.query<AuditEventRow>(
      `SELECT event.id,${MICROSECOND_UTC} AS occurred_at_text,event.surface,event.actor_id,
              event.actor_role,
              COALESCE(admin.email_original,agent.email_original) AS actor_email,
              COALESCE(admin.display_name,agent.display_name) AS actor_name,
              event.action,event.target_type,event.target_id,event.before,event.after,
              host(event.ip) AS ip,event.user_agent,event.request_id,
              event.recorded_in_transaction
         FROM admin_audit_events event
         LEFT JOIN admin_identities admin ON admin.id=event.actor_id AND event.surface='ADMIN'
         LEFT JOIN support_agents agent ON agent.id=event.actor_id AND event.surface='SUPPORT'
        ${clauses.length === 0 ? "" : `WHERE ${clauses.join(" AND ")}`}
        ORDER BY event.occurred_at DESC,event.id DESC
        LIMIT $${values.length}`,
      values,
    );
    const hasMore = result.rows.length > filters.limit;
    const page = result.rows.slice(0, filters.limit);
    const last = page.at(-1);
    return Object.freeze({
      items: Object.freeze(
        page.map((row) =>
          Object.freeze({
            id: row.id,
            occurredAt: row.occurred_at_text,
            surface: row.surface,
            actor: Object.freeze({
              id: row.actor_id,
              role: row.actor_role,
              email: row.actor_email,
              displayName: row.actor_name,
            }),
            action: row.action,
            target: Object.freeze({ type: row.target_type, id: row.target_id }),
            before: row.before,
            after: row.after,
            ip: row.ip,
            userAgent: row.user_agent,
            requestId: row.request_id,
            recordedInTransaction: row.recorded_in_transaction,
          }),
        ),
      ),
      pagination: Object.freeze({
        limit: filters.limit,
        hasMore,
        nextCursor:
          hasMore && last !== undefined
            ? encodeAuditCursor({ at: last.occurred_at_text, id: last.id })
            : null,
      }),
    });
  }
}
