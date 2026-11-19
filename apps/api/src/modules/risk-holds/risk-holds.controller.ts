import { Body, Controller, Get, Headers, Inject, Param, Post, Query, Req } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { z } from "zod";
import { AdminAudit } from "../../platform/audit/index.js";
import { ZodValidationPipe } from "../../platform/http/zod-validation.pipe.js";
import { AUTH_COOKIES } from "../../platform/security/auth-surface.js";
import { assertCsrf } from "../../platform/security/origin-csrf.js";
import {
  AdminAuthService,
  assertAdminPrincipal,
  assertSuperAdmin,
  type AdminPermission,
} from "../auth/admin/index.js";
import { headerValue, parseCookies, type BrowserRequest } from "../auth/shared/index.js";
import {
  riskHoldListFiltersSchema,
  riskHoldResolutionSchema,
  type RiskHoldListFilters,
  type RiskHoldResolutionInput,
} from "./risk-holds.schemas.js";
import { RiskHoldsService } from "./risk-holds.service.js";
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

/** Authorized backend review of shared account risk holds. Reads need RISK_HOLDS_READ. A
 * disposition needs RISK_HOLDS_RESOLVE, CSRF and a single-use RISK_HOLD_RESOLUTION
 * re-authentication proof; dismissing a hold (NO_CLAIM) additionally needs a Super Admin. */
@AdminRoute()
@Controller("admin/risk-holds")
export class RiskHoldsController {
  private readonly config = loadApiConfig();

  constructor(
    @Inject(RiskHoldsService) private readonly holds: RiskHoldsService,
    @Inject(AdminAuthService) private readonly auth: AdminAuthService,
  ) {}

  private async principal(request: HttpRequest, permission: AdminPermission) {
    const access = parseCookies(request.headers["cookie"])[AUTH_COOKIES.ADMIN.access];
    if (access === undefined) throw new Error("AUTHENTICATION_REQUIRED");
    const principal = await this.auth.authenticate(access);
    assertAdminPrincipal(principal);
    await this.auth.authorize(principal, permission);
    return principal;
  }

  @Get()
  async list(
    @Query(new ZodValidationPipe(riskHoldListFiltersSchema)) filters: RiskHoldListFilters,
    @Req() request: HttpRequest,
  ) {
    await this.principal(request, "RISK_HOLDS_READ");
    return envelope(request, await this.holds.list(filters));
  }

  @Get(":id")
  async detail(
    @Param("id", new ZodValidationPipe(z.string().uuid())) id: string,
    @Req() request: HttpRequest,
  ) {
    await this.principal(request, "RISK_HOLDS_READ");
    return envelope(request, await this.holds.detail(id));
  }

  @Post(":id/resolve")
  @AdminAudit({ action: "RISK_HOLD_RESOLVE", targetType: "ACCOUNT_RISK_HOLD", targetParam: "id" })
  async resolve(
    @Param("id", new ZodValidationPipe(z.string().uuid())) id: string,
    @Body(new ZodValidationPipe(riskHoldResolutionSchema)) input: RiskHoldResolutionInput,
    @Headers("x-admin-reauth-proof") reauthProof: string | undefined,
    @Req() request: HttpRequest,
  ) {
    const cookies = parseCookies(request.headers["cookie"]);
    assertCsrf({
      origin: headerValue(request.headers["origin"]),
      allowedOrigins: this.config.corsAllowedOrigins,
      cookieToken: cookies[this.config.cookies.csrfCookieName],
      headerToken: headerValue(request.headers["x-csrf-token"]),
    });
    const principal = await this.principal(request, "RISK_HOLDS_RESOLVE");
    if (input.decision === "NO_CLAIM") assertSuperAdmin(principal);
    if (reauthProof === undefined) throw new Error("ADMIN_REAUTH_PROOF_REQUIRED");
    await this.auth.consumeReauthProof(reauthProof, principal, "RISK_HOLD_RESOLUTION");
    return envelope(
      request,
      await this.holds.resolve(id, input, {
        actorId: principal.subjectId,
        actorRole: principal.role === "SUPER_ADMIN" ? "SUPER_ADMIN" : "ADMIN",
        sessionId: principal.sessionId,
        requestId: request.requestId ?? "unknown",
        correlationId: headerValue(request.headers["x-correlation-id"]) ?? null,
      }),
    );
  }
}
