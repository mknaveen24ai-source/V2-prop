import { Body, Controller, Headers, Inject, Param, Post, Req } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { idempotencyKeySchema } from "@propfirm/contracts/common";
import {
  qualificationResolveRequestSchema,
  type QualificationResolveRequest,
} from "@propfirm/contracts/admin-operations";
import { z } from "zod";
import { AdminAudit, recordAdminAuditEvent } from "../../../platform/audit/index.js";
import { ZodValidationPipe } from "../../../platform/http/zod-validation.pipe.js";
import { AUTH_COOKIES } from "../../../platform/security/auth-surface.js";
import { assertCsrf } from "../../../platform/security/origin-csrf.js";
import { AdminAuthService, assertAdminPrincipal } from "../../auth/admin/index.js";
import { headerValue, parseCookies, type BrowserRequest } from "../../auth/shared/index.js";
import { QualificationResolveService } from "../infrastructure/qualification-resolve.service.js";
import { AdminRoute } from "../../../platform/security/route-audience.js";

interface HttpRequest extends BrowserRequest {
  readonly requestId?: string;
}

/**
 * POST /admin/challenge-reviews/:attemptId/reconciliation/resolve. CHALLENGE_REVIEW_DECIDE, CSRF, a
 * single-use `EVALUATION_RECONCILIATION_RESOLVE` proof, a reason, fences and an `Idempotency-Key`
 * header equal to the body key. Re-runs the Phase 6 proof; no money, target, risk or liquidation
 * fact is editable and no approval, advance or Funded grant follows.
 */
@AdminRoute()
@Controller("admin/challenge-reviews")
export class AdminQualificationResolveController {
  private readonly config = loadApiConfig();

  constructor(
    @Inject(QualificationResolveService) private readonly resolver: QualificationResolveService,
    @Inject(AdminAuthService) private readonly auth: AdminAuthService,
  ) {}

  @Post(":attemptId/reconciliation/resolve")
  @AdminAudit({
    action: "EVALUATION_RECONCILIATION_RESOLVE",
    targetType: "CHALLENGE_PHASE_ATTEMPT",
    targetParam: "attemptId",
  })
  async resolve(
    @Param("attemptId", new ZodValidationPipe(z.string().uuid())) attemptId: string,
    @Body(new ZodValidationPipe(qualificationResolveRequestSchema))
    body: QualificationResolveRequest,
    @Headers("idempotency-key") header: string | undefined,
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
    await this.auth.authorize(principal, "CHALLENGE_REVIEW_DECIDE");
    if (header === undefined || !idempotencyKeySchema.safeParse(header).success)
      throw new Error("IDEMPOTENCY_KEY_REQUIRED");
    if (header !== body.idempotencyKey) throw new Error("IDEMPOTENCY_KEY_REQUIRED");
    if (proof === undefined) throw new Error("ADMIN_REAUTH_PROOF_REQUIRED");
    await this.auth.consumeReauthProof(proof, principal, "EVALUATION_RECONCILIATION_RESOLVE");
    const result = await this.resolver.resolve(attemptId, body, header, {
      adminId: principal.subjectId,
      recordAudit: async (tx, after) => {
        if (!(await recordAdminAuditEvent(tx, { targetId: attemptId, after })))
          throw new Error("ADMIN_AUDIT_CONTEXT_MISSING");
      },
      recordReplay: async (tx) => {
        await recordAdminAuditEvent(tx, { targetId: attemptId, after: { idempotentReplay: true } });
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
