import { Body, Controller, Get, Param, Post, Req } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { z } from "zod";
import { AdminAudit } from "../../../platform/audit/index.js";
import { ZodValidationPipe } from "../../../platform/http/zod-validation.pipe.js";
import { AUTH_COOKIES } from "../../../platform/security/auth-surface.js";
import { assertCsrf } from "../../../platform/security/origin-csrf.js";
import {
  AdminAuthService,
  assertAdminPrincipal,
  type AdminPermission,
} from "../../auth/admin/index.js";
import { headerValue, parseCookies, type BrowserRequest } from "../../auth/shared/index.js";
import { TraderAuthService } from "../../auth/trader/index.js";
import { DrizzleUniversalFundedService } from "../infrastructure/index.js";
import { AdminRoute, TraderRoute } from "../../../platform/security/route-audience.js";

interface HttpRequest extends BrowserRequest {
  readonly requestId?: string;
}

function envelope(request: HttpRequest, data: unknown) {
  return { data, meta: { requestId: request.requestId ?? "unknown" } };
}

@TraderRoute()
@Controller("funded")
export class TraderUniversalFundedController {
  constructor(
    private readonly funded: DrizzleUniversalFundedService,
    private readonly traderAuth: TraderAuthService,
  ) {}

  @Get()
  async list(@Req() request: HttpRequest) {
    const access = parseCookies(request.headers["cookie"])[AUTH_COOKIES.TRADER.access];
    if (access === undefined) throw new Error("AUTHENTICATION_REQUIRED");
    const principal = await this.traderAuth.authenticate(access);
    return envelope(request, await this.funded.list(principal.subjectId));
  }
}

const activateSchema = z.object({ reason: z.string().trim().min(3).max(500) }).strict();

@AdminRoute()
@Controller("admin/funded")
export class AdminUniversalFundedController {
  private readonly config = loadApiConfig();

  constructor(
    private readonly funded: DrizzleUniversalFundedService,
    private readonly adminAuth: AdminAuthService,
  ) {}

  private async principal(request: HttpRequest, permission: AdminPermission) {
    const access = parseCookies(request.headers["cookie"])[AUTH_COOKIES.ADMIN.access];
    if (access === undefined) throw new Error("AUTHENTICATION_REQUIRED");
    const principal = await this.adminAuth.authenticate(access);
    assertAdminPrincipal(principal);
    await this.adminAuth.authorize(principal, permission);
    return principal;
  }

  @Get()
  async list(@Req() request: HttpRequest) {
    await this.principal(request, "FUNDED_READ");
    return envelope(request, await this.funded.list());
  }

  @Post(":id/activate")
  @AdminAudit({
    action: "FUNDED_ACCOUNT_ACTIVATE",
    targetType: "FUNDED_ACCOUNT",
    targetParam: "id",
  })
  async activate(
    @Param("id", new ZodValidationPipe(z.string().uuid())) id: string,
    @Body(new ZodValidationPipe(activateSchema)) input: z.infer<typeof activateSchema>,
    @Req() request: HttpRequest,
  ) {
    const cookies = parseCookies(request.headers["cookie"]);
    assertCsrf({
      origin: headerValue(request.headers["origin"]),
      allowedOrigins: this.config.corsAllowedOrigins,
      cookieToken: cookies[this.config.cookies.csrfCookieName],
      headerToken: headerValue(request.headers["x-csrf-token"]),
    });
    const principal = await this.principal(request, "FUNDED_MANAGE");
    return envelope(
      request,
      await this.funded.activatePending(id, new Date(), {
        adminId: principal.subjectId,
        reason: input.reason,
      }),
    );
  }
}
