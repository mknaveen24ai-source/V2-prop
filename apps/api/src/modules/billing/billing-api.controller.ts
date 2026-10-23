import { postgresUuidSchema } from "../commerce/presentation/postgres-uuid.schema.js";
import { couponPreviewSchema } from "../coupons/coupon.schemas.js";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import {
  RedisSecurityCoordinator,
  assertRateLimit,
  rateLimitFingerprint,
} from "../../platform/security/redis-security.js";
import { Body, Controller, Get, Headers, Inject, Optional, Param, Post, Req } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { z } from "zod";
import { ZodValidationPipe } from "../../platform/http/zod-validation.pipe.js";
import { AUTH_COOKIES } from "../../platform/security/auth-surface.js";
import { assertCsrf } from "../../platform/security/origin-csrf.js";
import { headerValue, parseCookies, type BrowserRequest } from "../auth/shared/index.js";
import { TraderAuthService } from "../auth/trader/index.js";
import { WeeklyBillingService } from "./weekly-billing-service.js";
import { InitiateBillingPayment } from "./initiate-billing-payment.js";

export const weeklyPurchaseSchema = z
  .object({
    productId: postgresUuidSchema,
    affiliateCode: z.string().trim().min(1).max(100).optional(),
    couponCode: z.string().trim().min(3).max(64).optional(),
    couponVersion: z.string().regex(/^\d+$/).optional(),
  })
  .strict();
export const billingObligationSchema = z
  .object({
    purpose: z.enum(["SUBSCRIPTION_RENEWAL", "FUNDED_UNLOCK"]),
    couponCode: z.string().trim().min(3).max(64).optional(),
    couponVersion: z.string().regex(/^\d+$/).optional(),
  })
  .strict();
const empty = z.object({}).strict();
@Controller("billing")
export class BillingApiController {
  private readonly config = loadApiConfig();
  constructor(
    @Inject(WeeklyBillingService) private readonly billing: WeeklyBillingService,
    @Inject(InitiateBillingPayment) private readonly initiation: InitiateBillingPayment,
    @Inject(TraderAuthService) private readonly auth: TraderAuthService,
    @Optional() @Inject(RuntimeClients) private readonly clients?: RuntimeClients,
  ) {}
  private async principal(request: BrowserRequest, mutation = false) {
    const cookies = parseCookies(request.headers["cookie"]);
    if (mutation)
      assertCsrf({
        origin: headerValue(request.headers["origin"]),
        allowedOrigins: this.config.corsAllowedOrigins,
        cookieToken: cookies[this.config.cookies.csrfCookieName],
        headerToken: headerValue(request.headers["x-csrf-token"]),
      });
    const access = cookies[AUTH_COOKIES.TRADER.access];
    if (!access) throw new Error("AUTHENTICATION_REQUIRED");
    return this.auth.authenticate(access);
  }
  private async couponRate(userId: string) {
    if (!this.clients) throw new Error("SECURITY_COORDINATION_UNAVAILABLE");
    await this.clients.connect();
    await assertRateLimit(
      new RedisSecurityCoordinator(this.clients.redis),
      "coupon",
      rateLimitFingerprint(userId),
      30,
      60,
    );
  }
  @Post("coupons/preview")
  async preview(
    @Body(new ZodValidationPipe(couponPreviewSchema)) input: z.infer<typeof couponPreviewSchema>,
    @Req() request: BrowserRequest,
  ) {
    const p = await this.principal(request, true);
    await this.couponRate(p.subjectId);
    return { data: await this.billing.previewCoupon({ ...input, userId: p.subjectId }) };
  }
  @Post("subscriptions")
  async purchase(
    @Body(new ZodValidationPipe(weeklyPurchaseSchema)) input: z.infer<typeof weeklyPurchaseSchema>,
    @Headers("idempotency-key") key: string | undefined,
    @Req() request: BrowserRequest,
  ) {
    const principal = await this.principal(request, true);
    await this.auth.rateLimitRequest("checkout", request.ip, principal.subjectId);
    if (!key?.trim() || key.length > 200) throw new Error("IDEMPOTENCY_KEY_REQUIRED");
    if (input.couponCode !== undefined) await this.couponRate(principal.subjectId);
    return {
      data: await this.billing.purchase({
        userId: principal.subjectId,
        productId: input.productId,
        idempotencyKey: key,
        ...(input.affiliateCode === undefined ? {} : { affiliateCode: input.affiliateCode }),
        ...(input.couponCode === undefined ? {} : { couponCode: input.couponCode }),
        ...(input.couponVersion === undefined ? {} : { couponVersion: input.couponVersion }),
      }),
    };
  }
  @Post("subscriptions/:id/obligations")
  async obligation(
    @Param("id", new ZodValidationPipe(postgresUuidSchema)) id: string,
    @Body(new ZodValidationPipe(billingObligationSchema))
    input: z.infer<typeof billingObligationSchema>,
    @Headers("idempotency-key") key: string | undefined,
    @Req() request: BrowserRequest,
  ) {
    const principal = await this.principal(request, true);
    if (!key?.trim() || key.length > 200) throw new Error("IDEMPOTENCY_KEY_REQUIRED");
    if (input.couponCode !== undefined) await this.couponRate(principal.subjectId);
    return {
      data: await this.billing.createPaymentObligation({
        userId: principal.subjectId,
        subscriptionId: id,
        purpose: input.purpose,
        idempotencyKey: key,
        ...(input.couponCode === undefined ? {} : { couponCode: input.couponCode }),
        ...(input.couponVersion === undefined ? {} : { couponVersion: input.couponVersion }),
      }),
    };
  }
  @Post("obligations/:id/payments")
  async payment(
    @Param("id", new ZodValidationPipe(postgresUuidSchema)) id: string,
    @Body(new ZodValidationPipe(empty)) _input: z.infer<typeof empty>,
    @Headers("idempotency-key") key: string | undefined,
    @Req() request: BrowserRequest,
  ) {
    const principal = await this.principal(request, true);
    await this.auth.rateLimitRequest("checkout", request.ip, principal.subjectId);
    if (!key) throw new Error("IDEMPOTENCY_KEY_REQUIRED");
    return {
      data: await this.initiation.execute({
        userId: principal.subjectId,
        obligationId: id,
        idempotencyKey: key,
      }),
    };
  }
  @Get("payments/:id")
  async paymentStatus(
    @Param("id", new ZodValidationPipe(postgresUuidSchema)) id: string,
    @Req() request: BrowserRequest,
  ) {
    const principal = await this.principal(request);
    return { data: await this.initiation.status(principal.subjectId, id) };
  }
  @Get("subscriptions/:id/eligibility")
  async eligibility(
    @Param("id", new ZodValidationPipe(postgresUuidSchema)) id: string,
    @Req() request: BrowserRequest,
  ) {
    const principal = await this.principal(request);
    return { data: await this.billing.eligibility(principal.subjectId, id) };
  }
}
