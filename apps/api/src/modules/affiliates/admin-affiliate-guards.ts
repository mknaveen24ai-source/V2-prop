/**
 * Shared guards of the Admin affiliate controllers (PV-ROLLING-MODEL-002 Phase 8 split).
 *
 * The configuration controller (`AdminAffiliateConfigController`) and the staged finance controller
 * (`AdminAffiliateController`, withdrawals) must apply the SAME order on every request: Admin
 * surface cookie and CSRF/Origin, authentication, permission, rate limit, `Idempotency-Key`,
 * single-use scoped reauth proof (where a scope is named), then one audited idempotent command
 * (`AffiliateAdminCommandRunner`). It lives once, here; neither controller re-implements it.
 */
import { HttpException } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { ZodValidationPipe } from "../../platform/http/zod-validation.pipe.js";
import type { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { AUTH_COOKIES, type SessionPrincipal } from "../../platform/security/auth-surface.js";
import { assertCsrf } from "../../platform/security/origin-csrf.js";
import {
  RedisSecurityCoordinator,
  assertRateLimit,
  rateLimitFingerprint,
} from "../../platform/security/redis-security.js";
import type { AdminAuthService } from "../auth/admin/index.js";
import {
  assertAdminPrincipal,
  type AdminPermission,
  type AdminReauthScope,
} from "../auth/admin/index.js";
import { headerValue, parseCookies, type BrowserRequest } from "../auth/shared/index.js";
import { postgresUuidSchema } from "../commerce/presentation/postgres-uuid.schema.js";
import { AffiliateAdminCommandRunner, type AdminCommand } from "./affiliate-admin-command.js";
import { toHttpError } from "./affiliate-http-errors.js";
import { IDEMPOTENCY_KEY_PATTERN } from "./affiliate.schemas.js";

export interface HttpRequest extends BrowserRequest {
  readonly requestId?: string;
}

export const uuid = new ZodValidationPipe(postgresUuidSchema);

export function envelope(request: HttpRequest, data: unknown, replayed = false) {
  return Object.freeze({
    data,
    meta: Object.freeze({
      requestId: request.requestId ?? "unknown",
      ...(replayed ? { replayed: true } : {}),
    }),
  });
}

export function notFound(code: string): HttpException {
  return new HttpException({ code, message: "Request could not be completed" }, 404);
}

export interface MutationArguments<Result> {
  readonly request: HttpRequest;
  readonly permission: AdminPermission;
  readonly reauthScope: AdminReauthScope | null;
  readonly idempotencyKey: string | undefined;
  readonly reauthProof: string | undefined;
  readonly command: string;
  readonly fingerprint: unknown;
  readonly targetId: string | null;
  /** Evaluated after authentication, permission and the pre-flight (never before). */
  readonly before?: () => Promise<unknown>;
  readonly after?: unknown;
  readonly execute: AdminCommand<Result>["execute"];
  /** Optional pre-flight on the authenticated principal (scope ownership checks). */
  readonly preflight?: () => Promise<void>;
}

export abstract class AdminAffiliateGuardedController {
  protected readonly config = loadApiConfig();
  protected readonly commands: AffiliateAdminCommandRunner;

  protected constructor(
    protected readonly auth: AdminAuthService,
    protected readonly clients: RuntimeClients,
  ) {
    this.commands = new AffiliateAdminCommandRunner(clients);
  }

  // ------------------------------------------------------------------ guards

  protected async principal(
    request: HttpRequest,
    permission: AdminPermission,
    mutation: boolean,
  ): Promise<SessionPrincipal> {
    const cookies = parseCookies(request.headers["cookie"]);
    if (mutation)
      assertCsrf({
        origin: headerValue(request.headers["origin"]),
        allowedOrigins: this.config.corsAllowedOrigins,
        cookieToken: cookies[this.config.cookies.csrfCookieName],
        headerToken: headerValue(request.headers["x-csrf-token"]),
      });
    const access = cookies[AUTH_COOKIES.ADMIN.access];
    if (access === undefined) throw new Error("AUTHENTICATION_REQUIRED");
    const principal = await this.auth.authenticate(access);
    assertAdminPrincipal(principal);
    await this.auth.authorize(principal, permission);
    return principal;
  }

  protected async rateLimit(principal: SessionPrincipal): Promise<void> {
    await this.clients.connect();
    await assertRateLimit(
      new RedisSecurityCoordinator(this.clients.redis),
      "affiliate-admin",
      rateLimitFingerprint(principal.subjectId),
      60,
      60,
    );
  }

  protected async read<T>(
    request: HttpRequest,
    permission: AdminPermission,
    load: () => Promise<T>,
  ): Promise<ReturnType<typeof envelope>> {
    await this.principal(request, permission, false);
    try {
      return envelope(request, await load());
    } catch (error: unknown) {
      throw toHttpError(error);
    }
  }

  protected async mutate<Result>(
    args: MutationArguments<Result>,
  ): Promise<ReturnType<typeof envelope>> {
    const principal = await this.principal(args.request, args.permission, true);
    await this.rateLimit(principal);
    if (args.idempotencyKey === undefined || !IDEMPOTENCY_KEY_PATTERN.test(args.idempotencyKey))
      throw new Error("IDEMPOTENCY_KEY_REQUIRED");
    if (args.reauthScope !== null) {
      if (args.reauthProof === undefined) throw new Error("ADMIN_REAUTH_PROOF_REQUIRED");
      await this.auth.consumeReauthProof(args.reauthProof, principal, args.reauthScope);
    }
    if (args.preflight !== undefined) await args.preflight();
    const before = args.before === undefined ? undefined : await args.before();
    const outcome = await this.commands.run<Result>({
      command: args.command,
      adminId: principal.subjectId,
      idempotencyKey: args.idempotencyKey,
      fingerprint: args.fingerprint,
      targetId: args.targetId,
      ...(before === undefined ? {} : { before }),
      ...(args.after === undefined ? {} : { after: args.after }),
      execute: args.execute,
    });
    return envelope(args.request, outcome.result, outcome.replayed);
  }

  /** A read-only preview: permission and CSRF, then one audit event (no exemption needed). */
  protected async preview<T>(
    request: HttpRequest,
    permission: AdminPermission,
    targetId: string | null,
    load: () => Promise<T>,
  ): Promise<ReturnType<typeof envelope>> {
    const principal = await this.principal(request, permission, true);
    await this.rateLimit(principal);
    let data: T;
    try {
      data = await load();
    } catch (error: unknown) {
      throw toHttpError(error);
    }
    await this.commands.recordRead({ targetId, after: { previewed: true } });
    return envelope(request, data);
  }
}
