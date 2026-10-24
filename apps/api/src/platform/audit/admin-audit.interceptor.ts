import {
  Inject,
  Injectable,
  Logger,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from "@nestjs/common";
import { PATH_METADATA } from "@nestjs/common/constants.js";
import { Reflector } from "@nestjs/core";
import { loadApiConfig } from "@propfirm/config/server";
import { withTransaction } from "@propfirm/database";
import { Observable, concatMap } from "rxjs";
import { RuntimeClients } from "../infrastructure/runtime-clients.js";
import { runWithAdminAudit, type AdminAuditContext } from "./admin-audit.context.js";
import { ADMIN_AUDIT_METADATA, type AdminAuditOptions } from "./admin-audit.decorators.js";
import { recordFallbackAdminAuditEvent } from "./admin-audit.recorder.js";

interface AuditRequest {
  readonly ip?: string;
  readonly requestId?: string;
  readonly params?: Readonly<Record<string, string | undefined>>;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
}

function controllerPath(target: unknown): string {
  const path: unknown = Reflect.getMetadata(PATH_METADATA, target as object);
  return Array.isArray(path) ? String(path[0] ?? "") : typeof path === "string" ? path : "";
}

export function auditSurface(controller: unknown): "ADMIN" | "SUPPORT" {
  return controllerPath(controller).startsWith("support-agent") ? "SUPPORT" : "ADMIN";
}

/** O-02: a global interceptor gives every `@AdminAudit` handler its audit context and then
 * verifies the service recorded the event in its own transaction. A handler that succeeds
 * without doing so fails in tests (`ADMIN_AUDIT_NOT_RECORDED`) and is repaired in production by
 * a clearly marked fallback row plus a structured error log. A failed handler leaves no row: the
 * audit insert rolled back with the action. */
@Injectable()
export class AdminAuditInterceptor implements NestInterceptor {
  private readonly logger = new Logger("AdminAudit");

  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(RuntimeClients) private readonly clients: RuntimeClients,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== "http") return next.handle();
    const options = this.reflector.get<AdminAuditOptions | undefined>(
      ADMIN_AUDIT_METADATA,
      context.getHandler(),
    );
    if (options === undefined) return next.handle();

    const request = context.switchToHttp().getRequest<AuditRequest>();
    const userAgent = request.headers["user-agent"];
    const handler = `${context.getClass().name}.${context.getHandler().name}`;
    const audit: AdminAuditContext = {
      handler,
      surface: auditSurface(context.getClass()),
      action: options.action,
      targetType: options.targetType,
      routeTargetId:
        options.targetParam === undefined ? null : (request.params?.[options.targetParam] ?? null),
      ip: request.ip ?? null,
      userAgent: typeof userAgent === "string" ? userAgent : null,
      requestId: request.requestId ?? "unknown",
      actor: undefined,
      recorded: 0,
    };
    return new Observable((subscriber) => {
      const subscription = runWithAdminAudit(audit, () =>
        next
          .handle()
          .pipe(
            concatMap(async (value: unknown) => {
              await this.afterSuccess(audit);
              return value;
            }),
          )
          .subscribe(subscriber),
      );
      return () => subscription.unsubscribe();
    });
  }

  private async afterSuccess(audit: AdminAuditContext): Promise<void> {
    if (audit.recorded > 0) return;
    if (loadApiConfig().nodeEnv === "test")
      throw new Error(`ADMIN_AUDIT_NOT_RECORDED: ${audit.handler}`);
    const detail = {
      event: "ADMIN_AUDIT_NOT_RECORDED_IN_TRANSACTION",
      handler: audit.handler,
      action: audit.action,
      targetType: audit.targetType,
      targetId: audit.routeTargetId,
      actorId: audit.actor?.id ?? null,
      requestId: audit.requestId,
    };
    try {
      await withTransaction(this.clients.database.pool, (transaction) =>
        recordFallbackAdminAuditEvent(transaction, audit),
      );
      this.logger.error(JSON.stringify({ ...detail, fallbackRowWritten: true }));
    } catch (error: unknown) {
      this.logger.error(
        JSON.stringify({
          ...detail,
          fallbackRowWritten: false,
          errorName: error instanceof Error ? error.name : "UnknownError",
        }),
      );
    }
  }
}
