import { Body, Controller, Get, Header, Headers, Inject, Param, Post, Req } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import {
  boundaryDayParamSchema,
  boundaryDayReleaseRequestSchema,
  type BoundaryDayReleaseRequest,
} from "@propfirm/contracts/admin-operations";
import { z } from "zod";
import {
  AdminAudit,
  recordAdminAuditEvent,
  recordAdminAuditEventWithId,
} from "../../platform/audit/index.js";
import { ZodValidationPipe } from "../../platform/http/zod-validation.pipe.js";
import { AUTH_COOKIES } from "../../platform/security/auth-surface.js";
import { assertCsrf } from "../../platform/security/origin-csrf.js";
import { AdminAuthService, assertAdminPrincipal } from "../auth/admin/index.js";
import { headerValue, parseCookies, type BrowserRequest } from "../auth/shared/index.js";
import { BoundaryDayReleaseService } from "./boundary-day-release.service.js";
import { AdminRoute } from "../../platform/security/route-audience.js";

interface HttpRequest extends BrowserRequest {
  readonly requestId?: string;
}

/**
 * POST /admin/accounts/:id/boundary-days/:day/release. ACCOUNT_OPERATIONS_MANAGE, CSRF, a
 * single-use `RISK_BOUNDARY_DAY_RELEASE` reauth proof, a reason and a body idempotency key. The
 * body carries only evidence identifiers and fences (see the contract): never a number.
 */
@AdminRoute()
@Controller("admin/accounts")
export class BoundaryDayReleaseController {
  private readonly config = loadApiConfig();

  constructor(
    @Inject(BoundaryDayReleaseService) private readonly releases: BoundaryDayReleaseService,
    @Inject(AdminAuthService) private readonly auth: AdminAuthService,
  ) {}

  /** Read-only list of the account's boundary days (ACCOUNT_OPERATIONS_READ); no write, no number. */
  @Get(":id/boundary-days")
  @Header("cache-control", "no-store")
  async days(
    @Param("id", new ZodValidationPipe(z.string().uuid())) id: string,
    @Req() request: HttpRequest,
  ) {
    const access = parseCookies(request.headers["cookie"])[AUTH_COOKIES.ADMIN.access];
    if (access === undefined) throw new Error("AUTHENTICATION_REQUIRED");
    const principal = await this.auth.authenticate(access);
    assertAdminPrincipal(principal);
    await this.auth.authorize(principal, "ACCOUNT_OPERATIONS_READ");
    return {
      data: await this.releases.list(id),
      meta: { requestId: request.requestId ?? "unknown" },
    };
  }

  @Post(":id/boundary-days/:day/release")
  @AdminAudit({
    action: "RISK_BOUNDARY_DAY_RELEASE",
    targetType: "TRADING_ACCOUNT",
    targetParam: "id",
  })
  async release(
    @Param("id", new ZodValidationPipe(z.string().uuid())) id: string,
    @Param("day", new ZodValidationPipe(boundaryDayParamSchema)) day: string,
    @Body(new ZodValidationPipe(boundaryDayReleaseRequestSchema)) body: BoundaryDayReleaseRequest,
    @Headers("x-admin-reauth-proof") proof: string | undefined,
    @Req() request: HttpRequest,
  ) {
    const cookies = parseCookies(request.headers["cookie"]);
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
    await this.auth.authorize(principal, "ACCOUNT_OPERATIONS_MANAGE");
    if (proof === undefined) throw new Error("ADMIN_REAUTH_PROOF_REQUIRED");
    await this.auth.consumeReauthProof(proof, principal, "RISK_BOUNDARY_DAY_RELEASE");
    const result = await this.releases.release(id, day, body, {
      adminId: principal.subjectId,
      recordAudit: async (tx, after) => {
        const auditId = await recordAdminAuditEventWithId(tx, { targetId: id, after });
        if (auditId === null) throw new Error("ADMIN_AUDIT_CONTEXT_MISSING");
        return auditId;
      },
      recordReplay: async (tx) => {
        await recordAdminAuditEvent(tx, { targetId: id, after: { idempotentReplay: true } });
      },
    });
    return {
      data: result,
      meta: {
        requestId: request.requestId ?? "unknown",
        ...(result.replayed ? { replayed: true } : {}),
      },
    };
  }
}
