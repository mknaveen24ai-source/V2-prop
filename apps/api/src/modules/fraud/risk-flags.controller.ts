import { Body, Controller, Get, Inject, Param, Post, Query, Req } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { z } from "zod";
import { AdminAudit } from "../../platform/audit/index.js";
import { ZodValidationPipe } from "../../platform/http/zod-validation.pipe.js";
import { AUTH_COOKIES } from "../../platform/security/auth-surface.js";
import { assertCsrf } from "../../platform/security/origin-csrf.js";
import {
  AdminAuthService,
  assertAdminPrincipal,
  type AdminPermission,
} from "../auth/admin/index.js";
import { headerValue, parseCookies, type BrowserRequest } from "../auth/shared/index.js";
import {
  riskFlagListFiltersSchema,
  riskFlagReviewSchema,
  type RiskFlagListFilters,
  type RiskFlagReviewInput,
} from "./risk-flags.schemas.js";
import { RiskFlagsService } from "./risk-flags.service.js";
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

/** F-01/F-02 fraud risk flags. Reads need RISK_FLAGS_READ; a review needs RISK_FLAGS_REVIEW and
 * CSRF, is audited with the operator's reason, and either releases the payout hold (CLEAR) or
 * keeps it (CONFIRM). A reviewed flag is final. */
@AdminRoute()
@Controller("admin/risk-flags")
export class RiskFlagsController {
  private readonly config = loadApiConfig();

  constructor(
    @Inject(RiskFlagsService) private readonly flags: RiskFlagsService,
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
    @Query(new ZodValidationPipe(riskFlagListFiltersSchema)) filters: RiskFlagListFilters,
    @Req() request: HttpRequest,
  ) {
    await this.principal(request, "RISK_FLAGS_READ");
    return envelope(request, await this.flags.list(filters));
  }

  @Get(":id")
  async detail(
    @Param("id", new ZodValidationPipe(z.string().uuid())) id: string,
    @Req() request: HttpRequest,
  ) {
    await this.principal(request, "RISK_FLAGS_READ");
    return envelope(request, await this.flags.detail(id));
  }

  @Post(":id/review")
  @AdminAudit({ action: "RISK_FLAG_REVIEW", targetType: "RISK_FLAG", targetParam: "id" })
  async review(
    @Param("id", new ZodValidationPipe(z.string().uuid())) id: string,
    @Body(new ZodValidationPipe(riskFlagReviewSchema)) input: RiskFlagReviewInput,
    @Req() request: HttpRequest,
  ) {
    const cookies = parseCookies(request.headers["cookie"]);
    assertCsrf({
      origin: headerValue(request.headers["origin"]),
      allowedOrigins: this.config.corsAllowedOrigins,
      cookieToken: cookies[this.config.cookies.csrfCookieName],
      headerToken: headerValue(request.headers["x-csrf-token"]),
    });
    const principal = await this.principal(request, "RISK_FLAGS_REVIEW");
    return envelope(
      request,
      await this.flags.review(id, input, {
        actorId: principal.subjectId,
        actorRole: principal.role === "SUPER_ADMIN" ? "SUPER_ADMIN" : "ADMIN",
        sessionId: principal.sessionId,
        requestId: request.requestId ?? "unknown",
        correlationId: headerValue(request.headers["x-correlation-id"]) ?? null,
      }),
    );
  }
}

/** The payout approval screen: the open flags that currently hold this payout's user. */
@AdminRoute()
@Controller("admin/payouts")
export class PayoutRiskFlagsController {
  constructor(
    @Inject(RiskFlagsService) private readonly flags: RiskFlagsService,
    @Inject(AdminAuthService) private readonly auth: AdminAuthService,
  ) {}

  @Get(":payoutId/risk-flags")
  async forPayout(
    @Param("payoutId", new ZodValidationPipe(z.string().uuid())) payoutId: string,
    @Req() request: HttpRequest,
  ) {
    const access = parseCookies(request.headers["cookie"])[AUTH_COOKIES.ADMIN.access];
    if (access === undefined) throw new Error("AUTHENTICATION_REQUIRED");
    const principal = await this.auth.authenticate(access);
    assertAdminPrincipal(principal);
    await this.auth.authorize(principal, "PAYOUTS_READ");
    return envelope(request, await this.flags.forPayout(payoutId));
  }
}
