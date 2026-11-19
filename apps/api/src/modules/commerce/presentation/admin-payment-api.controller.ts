import { Body, Controller, Get, Inject, Param, Post, Query, Req } from "@nestjs/common";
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
import {
  AdminPaymentOperationsUseCases,
  ManualBundleFulfillmentUseCase,
} from "../application/index.js";
import {
  adminPaymentFiltersSchema,
  adminPaymentReasonSchema,
  manualInventoryFulfillmentSchema,
  type AdminPaymentFiltersRequest,
  type AdminPaymentReasonRequest,
  type ManualInventoryFulfillmentRequest,
} from "./admin-payment-api.schemas.js";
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
@Controller("admin/payments")
export class AdminPaymentApiController {
  private readonly config = loadApiConfig();

  constructor(
    @Inject(AdminPaymentOperationsUseCases)
    private readonly payments: AdminPaymentOperationsUseCases,
    @Inject(ManualBundleFulfillmentUseCase)
    private readonly manualBundleFulfillment: ManualBundleFulfillmentUseCase,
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
    @Query(new ZodValidationPipe(adminPaymentFiltersSchema)) filters: AdminPaymentFiltersRequest,
    @Req() request: HttpRequest,
  ) {
    await this.principal(request, "PAYMENTS_READ");
    return envelope(
      request,
      await this.payments.list({
        provider: filters.provider ?? null,
        status: filters.status ?? null,
        search: filters.search ?? null,
        createdFrom: filters.createdFrom === undefined ? null : new Date(filters.createdFrom),
        createdTo: filters.createdTo === undefined ? null : new Date(filters.createdTo),
        limit: filters.limit,
        offset: filters.offset,
      }),
    );
  }

  @Get(":paymentId")
  async detail(
    @Param("paymentId", new ZodValidationPipe(z.string().uuid())) paymentId: string,
    @Req() request: HttpRequest,
  ) {
    await this.principal(request, "PAYMENTS_READ");
    return envelope(request, await this.payments.detail(paymentId));
  }

  @Post(":paymentId/reconcile")
  @AdminAudit({ action: "PAYMENT_RECONCILE", targetType: "PAYMENT", targetParam: "paymentId" })
  async reconcile(
    @Param("paymentId", new ZodValidationPipe(z.string().uuid())) paymentId: string,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    await this.principal(request, "PAYMENTS_REVIEW");
    return envelope(request, await this.payments.reconcile(paymentId));
  }

  @Post(":paymentId/manual-review")
  @AdminAudit({
    action: "PAYMENT_KEEP_IN_MANUAL_REVIEW",
    targetType: "PAYMENT",
    targetParam: "paymentId",
  })
  async manualReview(
    @Param("paymentId", new ZodValidationPipe(z.string().uuid())) paymentId: string,
    @Body(new ZodValidationPipe(adminPaymentReasonSchema)) input: AdminPaymentReasonRequest,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.principal(request, "PAYMENTS_REVIEW");
    return envelope(
      request,
      await this.payments.keepInManualReview({
        publicPaymentId: paymentId,
        adminId: principal.subjectId,
        adminSessionId: principal.sessionId,
        reason: input.reason,
      }),
    );
  }

  @Post(":paymentId/retry-fulfillment")
  @AdminAudit({
    action: "PAYMENT_RETRY_FULFILLMENT",
    targetType: "PAYMENT",
    targetParam: "paymentId",
  })
  async retryFulfillment(
    @Param("paymentId", new ZodValidationPipe(z.string().uuid())) paymentId: string,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    await this.principal(request, "PAYMENTS_REVIEW");
    return envelope(request, await this.payments.retryFulfillment(paymentId));
  }

  @Post(":paymentId/manual-inventory-fulfill")
  @AdminAudit({
    action: "PAYMENT_MANUAL_INVENTORY_FULFILL",
    targetType: "PAYMENT",
    targetParam: "paymentId",
  })
  async fulfillManualInventoryReview(
    @Param("paymentId", new ZodValidationPipe(z.string().uuid())) paymentId: string,
    @Body(new ZodValidationPipe(manualInventoryFulfillmentSchema))
    input: ManualInventoryFulfillmentRequest,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.principal(request, "PAYMENTS_REVIEW");
    return envelope(
      request,
      await this.manualBundleFulfillment.execute({
        publicPaymentId: paymentId,
        adminId: principal.subjectId,
        reason: input.reason,
        allocatedAt: new Date(),
      }),
    );
  }
}
