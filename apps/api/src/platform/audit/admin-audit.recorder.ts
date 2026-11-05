import { randomUUID } from "node:crypto";
import { isIP } from "node:net";
import {
  currentAdminAudit,
  type AdminAuditActor,
  type AdminAuditActorRole,
  type AdminAuditContext,
} from "./admin-audit.context.js";
import { redactForAudit } from "./admin-audit.redaction.js";

/** The minimum a transaction style must offer. `DatabaseTransaction` (`withTransaction`), a
 * `pg` `PoolClient` and `DatabaseClient` all satisfy it. */
export interface AdminAuditExecutor {
  query(text: string, parameters: readonly unknown[]): Promise<unknown>;
}

export interface AdminAuditEventInput {
  /** Overrides the route parameter, e.g. the id a create operation just generated. */
  readonly targetId?: string | null;
  readonly before?: unknown;
  readonly after?: unknown;
  /** For unauthenticated-by-cookie flows (invitation completion); otherwise from `authenticate`. */
  readonly actor?: AdminAuditActor;
  /** Only for a handler that performs more than one distinct audited operation. */
  readonly action?: string;
  readonly targetType?: string;
}

const INSERT_SQL = `INSERT INTO admin_audit_events
  (id,surface,actor_id,actor_role,action,target_type,target_id,before,after,ip,user_agent,
   request_id,recorded_in_transaction)
  VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10::inet,$11,$12,$13)`;

export class AdminAuditError extends Error {
  override readonly name = "AdminAuditError";
  constructor(readonly code: string) {
    super(code);
  }
}

function json(value: unknown): string | null {
  const redacted = redactForAudit(value);
  return redacted === null ? null : JSON.stringify(redacted);
}

function insertParameters(
  context: AdminAuditContext,
  input: AdminAuditEventInput,
  actor: { readonly id: string | null; readonly role: AdminAuditActorRole },
  recordedInTransaction: boolean,
): unknown[] {
  const targetId = input.targetId === undefined ? context.routeTargetId : input.targetId;
  return [
    randomUUID(),
    context.surface,
    actor.id,
    actor.role,
    input.action ?? context.action,
    input.targetType ?? context.targetType,
    targetId === null ? null : String(targetId).slice(0, 200),
    json(input.before),
    json(input.after),
    context.ip !== null && isIP(context.ip) !== 0 ? context.ip : null,
    context.userAgent?.slice(0, 512) ?? null,
    context.requestId.slice(0, 200),
    recordedInTransaction,
  ];
}

/** Writes one audit event through the SAME transaction/client as the mutation, so the event and
 * the action commit or roll back together. Outside an audited HTTP request (scripts, direct
 * service calls in tests) there is no context and nothing is written; the global interceptor
 * guarantees that every audited HTTP handler either calls this or fails. Fails closed: an
 * actor-less audited request is an error, never a silently anonymous row. */
export async function recordAdminAuditEvent(
  executor: AdminAuditExecutor,
  input: AdminAuditEventInput = {},
): Promise<boolean> {
  const context = currentAdminAudit();
  if (context === undefined) return false;
  const actor = input.actor ?? context.actor;
  if (actor === undefined) throw new AdminAuditError("ADMIN_AUDIT_ACTOR_MISSING");
  await executor.query(INSERT_SQL, insertParameters(context, input, actor, true));
  context.recorded += 1;
  return true;
}

/** Same-transaction audit with its durable identity for authorization evidence. */
export async function recordAdminAuditEventWithId(
  executor: AdminAuditExecutor,
  input: AdminAuditEventInput = {},
): Promise<string | null> {
  const context = currentAdminAudit();
  if (context === undefined) return null;
  const actor = input.actor ?? context.actor;
  if (actor === undefined) throw new AdminAuditError("ADMIN_AUDIT_ACTOR_MISSING");
  const parameters = insertParameters(context, input, actor, true);
  await executor.query(INSERT_SQL, parameters);
  context.recorded += 1;
  return String(parameters[0]);
}

/** Production fallback only: the handler succeeded but its service path recorded no event in its
 * own transaction. The row says so (`recorded_in_transaction = false`). */
export async function recordFallbackAdminAuditEvent(
  executor: AdminAuditExecutor,
  context: AdminAuditContext,
): Promise<void> {
  const actor = context.actor ?? { id: null, role: "UNAUTHENTICATED" as const };
  await executor.query(INSERT_SQL, insertParameters(context, {}, actor, false));
}
