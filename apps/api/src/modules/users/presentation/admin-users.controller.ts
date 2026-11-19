import { Body, Controller, Get, Inject, Param, Post, Query, Req } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { z } from "zod";
import { AdminAudit, AdminAuditExempt } from "../../../platform/audit/index.js";
import { ZodValidationPipe } from "../../../platform/http/zod-validation.pipe.js";
import { AUTH_COOKIES } from "../../../platform/security/auth-surface.js";
import { assertCsrf } from "../../../platform/security/origin-csrf.js";
import { AdminAuthService } from "../../auth/admin/index.js";
import { headerValue, parseCookies, type BrowserRequest } from "../../auth/shared/index.js";
import { UserApiService } from "../application/user-api.service.js";
import { AdminTraderJourneyService } from "../application/admin-trader-journey.service.js";
import {
  adminReasonSchema,
  adminUserFiltersSchema,
  adminUserSearchSchema,
  type AdminReasonRequest,
  type AdminUserFilters,
  type AdminUserSearch,
} from "./user-api.schemas.js";
import { AdminRoute } from "../../../platform/security/route-audience.js";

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
@Controller("admin/users")
export class AdminUsersController {
  private readonly config = loadApiConfig();

  constructor(
    @Inject(UserApiService) private readonly users: UserApiService,
    @Inject(AdminAuthService) private readonly adminAuth: AdminAuthService,
    @Inject(AdminTraderJourneyService) private readonly journey: AdminTraderJourneyService,
  ) {}

  private async principal(request: HttpRequest) {
    const access = parseCookies(request.headers["cookie"])[AUTH_COOKIES.ADMIN.access];
    if (access === undefined) throw new Error("AUTHENTICATION_REQUIRED");
    return this.adminAuth.authenticate(access);
  }

  private async authorizeTrader360(request: HttpRequest) {
    const principal = await this.principal(request);
    await this.adminAuth.authorize(principal, "TRADER_360_READ");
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
    @Query(new ZodValidationPipe(adminUserFiltersSchema)) filters: AdminUserFilters,
    @Req() request: HttpRequest,
  ) {
    await this.authorizeTrader360(request);
    return envelope(
      request,
      await this.users.listAdminUsers({
        limit: filters.limit,
        ...(filters.status === undefined ? {} : { statuses: [filters.status] }),
        ...(filters.country === undefined ? {} : { country: filters.country }),
        ...(filters.createdFrom === undefined ? {} : { createdFrom: filters.createdFrom }),
        ...(filters.createdTo === undefined ? {} : { createdTo: filters.createdTo }),
        ...(filters.funded === undefined ? {} : { funded: filters.funded }),
        ...(filters.affiliate === undefined ? {} : { affiliate: filters.affiliate }),
        ...(filters.openSupportTicket === undefined
          ? {}
          : { openSupportTicket: filters.openSupportTicket }),
      }),
    );
  }

  @Post("search")
  @AdminAuditExempt(
    "Read-only trader search carried as POST for the query body; it changes no state.",
  )
  async search(
    @Body(new ZodValidationPipe(adminUserSearchSchema)) input: AdminUserSearch,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    await this.authorizeTrader360(request);
    return envelope(
      request,
      await this.users.listAdminUsers({
        limit: input.limit,
        ...(input.query === undefined ? {} : { query: input.query }),
        ...(input.statuses === undefined ? {} : { statuses: input.statuses }),
        ...(input.country === undefined ? {} : { country: input.country }),
        ...(input.createdFrom === undefined ? {} : { createdFrom: input.createdFrom }),
        ...(input.createdTo === undefined ? {} : { createdTo: input.createdTo }),
        ...(input.funded === undefined ? {} : { funded: input.funded }),
        ...(input.affiliate === undefined ? {} : { affiliate: input.affiliate }),
        ...(input.openSupportTicket === undefined
          ? {}
          : { openSupportTicket: input.openSupportTicket }),
      }),
    );
  }

  @Get(":id")
  async detail(
    @Param("id", new ZodValidationPipe(z.string().uuid())) id: string,
    @Req() request: HttpRequest,
  ) {
    await this.authorizeTrader360(request);
    return envelope(request, await this.users.adminUser(id));
  }

  @Get(":id/journey")
  async journeyDetail(
    @Param("id", new ZodValidationPipe(z.string().uuid())) id: string,
    @Req() request: HttpRequest,
  ) {
    await this.authorizeTrader360(request);
    await this.users.adminUser(id);
    return envelope(request, await this.journey.read(id));
  }

  @Post(":id/suspend")
  @AdminAudit({ action: "USER_SUSPEND", targetType: "USER", targetParam: "id" })
  async suspend(
    @Param("id", new ZodValidationPipe(z.string().uuid())) id: string,
    @Body(new ZodValidationPipe(adminReasonSchema)) input: AdminReasonRequest,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.principal(request);
    this.adminAuth.authorizeSuperAdmin(principal);
    return envelope(request, await this.users.suspend(principal.subjectId, id, input.reason));
  }

  @Post(":id/reactivate")
  @AdminAudit({ action: "USER_REACTIVATE", targetType: "USER", targetParam: "id" })
  async reactivate(
    @Param("id", new ZodValidationPipe(z.string().uuid())) id: string,
    @Body(new ZodValidationPipe(adminReasonSchema)) input: AdminReasonRequest,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.principal(request);
    this.adminAuth.authorizeSuperAdmin(principal);
    return envelope(request, await this.users.reactivate(principal.subjectId, id, input.reason));
  }

  @Get(":id/sessions")
  async sessions(
    @Param("id", new ZodValidationPipe(z.string().uuid())) id: string,
    @Req() request: HttpRequest,
  ) {
    await this.authorizeTrader360(request);
    return envelope(request, await this.users.adminUserSessions(id));
  }

  @Post(":id/logout-all")
  @AdminAudit({ action: "USER_LOGOUT_ALL", targetType: "USER", targetParam: "id" })
  async logoutAll(
    @Param("id", new ZodValidationPipe(z.string().uuid())) id: string,
    @Body(new ZodValidationPipe(adminReasonSchema)) input: AdminReasonRequest,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.principal(request);
    this.adminAuth.authorizeSuperAdmin(principal);
    return envelope(request, await this.users.logoutAll(principal.subjectId, id, input.reason));
  }
}
