import { Body, Controller, Get, Inject, Param, Post, Query, Req } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { z } from "zod";
import { ZodValidationPipe } from "../../../platform/http/zod-validation.pipe.js";
import { assertSurface, AUTH_COOKIES } from "../../../platform/security/auth-surface.js";
import { assertCsrf } from "../../../platform/security/origin-csrf.js";
import { AdminAuthService } from "../../auth/admin/index.js";
import { headerValue, parseCookies, type BrowserRequest } from "../../auth/shared/index.js";
import { AdminPaymentReviewUseCases } from "../application/index.js";
import {
  adminPaymentReviewDecisionSchema,
  adminPaymentReviewFiltersSchema,
  type AdminPaymentReviewDecisionRequest,
  type AdminPaymentReviewFilters,
} from "./admin-payment-api.schemas.js";

interface HttpRequest extends BrowserRequest {
  readonly requestId?: string;
}

function envelope(request: HttpRequest, data: unknown) {
  return Object.freeze({
    data,
    meta: Object.freeze({ requestId: request.requestId ?? "unknown" }),
  });
}

@Controller("admin/payments")
export class AdminPaymentApiController {
  private readonly config = loadApiConfig();

  constructor(
    @Inject(AdminPaymentReviewUseCases) private readonly reviews: AdminPaymentReviewUseCases,
    @Inject(AdminAuthService) private readonly adminAuth: AdminAuthService,
  ) {}

  private async principal(request: HttpRequest) {
    const access = parseCookies(request.headers["cookie"])[AUTH_COOKIES.ADMIN.access];
    if (access === undefined) throw new Error("AUTHENTICATION_REQUIRED");
    const principal = await this.adminAuth.authenticate(access);
    assertSurface(principal, "ADMIN", "SUPER_ADMIN");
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

  @Get("reviews")
  async queue(
    @Query(new ZodValidationPipe(adminPaymentReviewFiltersSchema))
    filters: AdminPaymentReviewFilters,
    @Req() request: HttpRequest,
  ) {
    await this.principal(request);
    return envelope(request, await this.reviews.list(filters.limit, filters.offset));
  }

  @Get(":paymentId/review")
  async detail(
    @Param("paymentId", new ZodValidationPipe(z.string().uuid())) paymentId: string,
    @Req() request: HttpRequest,
  ) {
    await this.principal(request);
    return envelope(request, await this.reviews.detail(paymentId));
  }

  @Post(":paymentId/approve")
  async approve(
    @Param("paymentId", new ZodValidationPipe(z.string().uuid())) paymentId: string,
    @Body(new ZodValidationPipe(adminPaymentReviewDecisionSchema))
    input: AdminPaymentReviewDecisionRequest,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.principal(request);
    return envelope(
      request,
      await this.reviews.approve({
        publicPaymentId: paymentId,
        adminId: principal.subjectId,
        adminSessionId: principal.sessionId,
        reason: input.reason,
        requestId: request.requestId ?? "unknown",
      }),
    );
  }

  @Post(":paymentId/reject")
  async reject(
    @Param("paymentId", new ZodValidationPipe(z.string().uuid())) paymentId: string,
    @Body(new ZodValidationPipe(adminPaymentReviewDecisionSchema))
    input: AdminPaymentReviewDecisionRequest,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.principal(request);
    return envelope(
      request,
      await this.reviews.reject({
        publicPaymentId: paymentId,
        adminId: principal.subjectId,
        adminSessionId: principal.sessionId,
        reason: input.reason,
        requestId: request.requestId ?? "unknown",
      }),
    );
  }
}
