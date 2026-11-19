import { Body, Controller, Get, Inject, Param, Post, Query, Req } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import type { ChallengePhaseAttemptId } from "@propfirm/contracts/ids";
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
import { SubmitChallengeReviewUseCase } from "../application/index.js";
import { DrizzleChallengeReviewQueryPersistence } from "../infrastructure/drizzle-challenge-review-query.persistence.js";
import {
  adminChallengeReviewDecisionSchema,
  adminChallengeReviewQueueSchema,
  type AdminChallengeReviewDecisionInput,
  type AdminChallengeReviewQueueInput,
} from "./admin-challenge-review.schemas.js";
import { AdminRoute } from "../../../platform/security/route-audience.js";

interface HttpRequest extends BrowserRequest {
  readonly requestId?: string;
}

@AdminRoute()
@Controller("admin/challenge-reviews")
export class AdminChallengeReviewController {
  private readonly config = loadApiConfig();
  constructor(
    @Inject(DrizzleChallengeReviewQueryPersistence)
    private readonly reads: DrizzleChallengeReviewQueryPersistence,
    @Inject(SubmitChallengeReviewUseCase) private readonly reviews: SubmitChallengeReviewUseCase,
    @Inject(AdminAuthService) private readonly adminAuth: AdminAuthService,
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
  async queue(
    @Query(new ZodValidationPipe(adminChallengeReviewQueueSchema))
    input: AdminChallengeReviewQueueInput,
    @Req() request: HttpRequest,
  ) {
    await this.principal(request, "CHALLENGE_REVIEW_READ");
    return {
      data: await this.reads.listAdminChallengeReviews(input),
      meta: { requestId: request.requestId ?? "unknown" },
    };
  }

  @Get(":attemptId")
  async detail(
    @Param("attemptId", new ZodValidationPipe(z.string().uuid())) attemptId: string,
    @Req() request: HttpRequest,
  ) {
    await this.principal(request, "CHALLENGE_REVIEW_READ");
    return {
      data: await this.reads.getAdminChallengeReviewDetail(attemptId),
      meta: { requestId: request.requestId ?? "unknown" },
    };
  }

  @Post(":attemptId/decision")
  @AdminAudit({
    action: "CHALLENGE_REVIEW_DECIDE",
    targetType: "CHALLENGE_PHASE_ATTEMPT",
    targetParam: "attemptId",
  })
  async decide(
    @Param("attemptId", new ZodValidationPipe(z.string().uuid())) attemptId: string,
    @Body(new ZodValidationPipe(adminChallengeReviewDecisionSchema))
    input: AdminChallengeReviewDecisionInput,
    @Req() request: HttpRequest,
  ) {
    const principal = await this.principal(request, "CHALLENGE_REVIEW_DECIDE");
    const cookies = parseCookies(request.headers["cookie"]);
    assertCsrf({
      origin: headerValue(request.headers["origin"]),
      allowedOrigins: this.config.corsAllowedOrigins,
      cookieToken: cookies[this.config.cookies.csrfCookieName],
      headerToken: headerValue(request.headers["x-csrf-token"]),
    });
    const result = await this.reviews.execute({
      decision: input.decision,
      reason: input.reason,
      idempotencyKey: input.idempotencyKey,
      ...(input.notes === undefined ? {} : { notes: input.notes }),
      attemptId: attemptId as ChallengePhaseAttemptId,
      adminId: principal.subjectId,
      requireFenceForMapped: true,
      ...(input.expectedAttemptVersion === undefined || input.expectedPhaseNumber === undefined
        ? {}
        : {
            expected: {
              attemptVersion: input.expectedAttemptVersion,
              phaseNumber: input.expectedPhaseNumber,
              ...(input.expectedLifecycleVersion === undefined
                ? {}
                : { lifecycleVersion: input.expectedLifecycleVersion }),
            },
          }),
    });
    return {
      data: {
        ...result,
        lifecycle: {
          ...result.lifecycle,
          basePublicNumber: result.lifecycle.basePublicNumber.toString(),
        },
      },
      meta: { requestId: request.requestId ?? "unknown" },
    };
  }
}
