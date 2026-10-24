import { AsyncLocalStorage } from "node:async_hooks";

export type AdminAuditSurface = "ADMIN" | "SUPPORT";
export type AdminAuditActorRole = "ADMIN" | "SUPER_ADMIN" | "SUPPORT_AGENT" | "UNAUTHENTICATED";

export interface AdminAuditActor {
  readonly id: string;
  readonly role: Exclude<AdminAuditActorRole, "UNAUTHENTICATED">;
}

/** Per-request audit state. Created by the global interceptor for every handler that declares
 * `@AdminAudit`; everything in it comes from the server (never from the request body). */
export interface AdminAuditContext {
  readonly handler: string;
  readonly surface: AdminAuditSurface;
  readonly action: string;
  readonly targetType: string;
  readonly routeTargetId: string | null;
  readonly ip: string | null;
  readonly userAgent: string | null;
  readonly requestId: string;
  /** Set where authentication succeeds (or passed explicitly at the recording call site). */
  actor: AdminAuditActor | undefined;
  /** Audit rows written through the recorder, in the transaction of the action, so far. */
  recorded: number;
}

const storage = new AsyncLocalStorage<AdminAuditContext>();

export function currentAdminAudit(): AdminAuditContext | undefined {
  return storage.getStore();
}

export function runWithAdminAudit<Result>(context: AdminAuditContext, run: () => Result): Result {
  return storage.run(context, run);
}

const ACTOR_ROLES: ReadonlySet<string> = new Set(["ADMIN", "SUPER_ADMIN", "SUPPORT_AGENT"]);

/** Called after a surface's own `authenticate` succeeds. A no-op outside an audited request. */
export function setAdminAuditActor(principal: {
  readonly subjectId: string;
  readonly role: string;
}): void {
  const context = storage.getStore();
  if (context === undefined || !ACTOR_ROLES.has(principal.role)) return;
  context.actor = { id: principal.subjectId, role: principal.role as AdminAuditActor["role"] };
}

/** For an action whose transaction lives in another service (Engine) and which wrote the audit
 * event itself: records that the request's audit obligation was met. */
export function acknowledgeExternalAdminAuditEvent(): void {
  const context = storage.getStore();
  if (context !== undefined) context.recorded += 1;
}
