import { Body, Controller, Get, Inject, Param, Post, Query, Req } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { z } from "zod";
import { AdminAudit } from "../../platform/audit/index.js";
import { ZodValidationPipe } from "../../platform/http/zod-validation.pipe.js";
import { AUTH_COOKIES } from "../../platform/security/auth-surface.js";
import { assertCsrf } from "../../platform/security/origin-csrf.js";
import { AdminAuthService } from "../auth/admin/index.js";
import { headerValue, parseCookies, type BrowserRequest } from "../auth/shared/index.js";
import {
  accountDeletionPreviewSchema,
  accountStatusMutationSchema,
  type AccountStatusMutationInput,
  accountListFiltersSchema,
  type AccountDeletionPreviewInput,
  type AccountListFilters,
} from "./account-operations.schemas.js";
import { AccountOperationsService } from "./account-operations.service.js";
import { AdminRoute } from "../../platform/security/route-audience.js";

interface HttpRequest extends BrowserRequest {
  readonly requestId?: string;
}

function envelope(request: HttpRequest, data: unknown) {
  return Object.freeze({
    data,
    meta: Object.freeze({ requestId: request.requestId ?? "unknown" }),
  });
}

@AdminRoute()
@Controller("admin/accounts")
export class AccountOperationsController {
  private readonly config = loadApiConfig();

  constructor(
    @Inject(AccountOperationsService) private readonly accounts: AccountOperationsService,
    @Inject(AdminAuthService) private readonly auth: AdminAuthService,
  ) {}

  private async principal(
    request: HttpRequest,
    permission: "ACCOUNT_OPERATIONS_READ" | "ACCOUNT_OPERATIONS_MANAGE" = "ACCOUNT_OPERATIONS_READ",
  ) {
    const access = parseCookies(request.headers["cookie"])[AUTH_COOKIES.ADMIN.access];
    if (access === undefined) throw new Error("AUTHENTICATION_REQUIRED");
    const principal = await this.auth.authenticate(access);
    await this.auth.authorize(principal, permission);
    return principal;
  }

  private assertMutation(request: HttpRequest): void {
    const cookies = parseCookies(request.headers["cookie"]);
    assertCsrf({
      origin: headerValue(request.headers["origin"]),
      allowedOrigins: this.config.corsAllowedOrigins,
      cookieToken: cookies[this.config.cookies.csrfCookieName],
      headerToken: headerValue(request.headers["x-csrf-token"]),
    });
  }

  @Get()
  async list(
    @Query(new ZodValidationPipe(accountListFiltersSchema)) filters: AccountListFilters,
    @Req() request: HttpRequest,
  ) {
    await this.principal(request);
    return envelope(request, await this.accounts.list(filters));
  }

  @Get(":id")
  async detail(
    @Param("id", new ZodValidationPipe(z.string().uuid())) id: string,
    @Req() request: HttpRequest,
  ) {
    await this.principal(request);
    return envelope(request, await this.accounts.detail(id));
  }

  @Post(":id/lock")
  @AdminAudit({ action: "ACCOUNT_LOCK", targetType: "TRADING_ACCOUNT", targetParam: "id" })
  async lock(
    @Param("id", new ZodValidationPipe(z.string().uuid())) id: string,
    @Body(new ZodValidationPipe(accountStatusMutationSchema)) input: AccountStatusMutationInput,
    @Req() request: HttpRequest,
  ) {
    return this.changeStatus(id, "LOCK", input, request);
  }

  @Post(":id/unlock")
  @AdminAudit({ action: "ACCOUNT_UNLOCK", targetType: "TRADING_ACCOUNT", targetParam: "id" })
  async unlock(
    @Param("id", new ZodValidationPipe(z.string().uuid())) id: string,
    @Body(new ZodValidationPipe(accountStatusMutationSchema)) input: AccountStatusMutationInput,
    @Req() request: HttpRequest,
  ) {
    return this.changeStatus(id, "UNLOCK", input, request);
  }

  private async changeStatus(
    id: string,
    action: "LOCK" | "UNLOCK",
    input: AccountStatusMutationInput,
    request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.principal(request, "ACCOUNT_OPERATIONS_MANAGE");
    return envelope(
      request,
      await this.accounts.changeStatus(id, action, input, {
        actorId: principal.subjectId,
        actorRole: principal.role === "SUPER_ADMIN" ? "SUPER_ADMIN" : "ADMIN",
        sessionId: principal.sessionId,
        requestId: request.requestId ?? "unknown",
        correlationId: headerValue(request.headers["x-correlation-id"]) ?? null,
      }),
    );
  }

  @Post(":id/deletion-preview")
  @AdminAudit({
    action: "ACCOUNT_DELETION_PREVIEW",
    targetType: "TRADING_ACCOUNT",
    targetParam: "id",
  })
  async deletionPreview(
    @Param("id", new ZodValidationPipe(z.string().uuid())) id: string,
    @Body(new ZodValidationPipe(accountDeletionPreviewSchema)) input: AccountDeletionPreviewInput,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.principal(request);
    return envelope(
      request,
      await this.accounts.deletionPreview(
        id,
        Object.freeze({
          actorId: principal.subjectId,
          actorRole: principal.role === "SUPER_ADMIN" ? "SUPER_ADMIN" : "ADMIN",
          sessionId: principal.sessionId,
          requestId: request.requestId ?? "unknown",
          correlationId: headerValue(request.headers["x-correlation-id"]) ?? null,
        }),
        input.reason,
      ),
    );
  }
}
