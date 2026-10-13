import { Body, Controller, Get, Headers, Inject, Param, Post, Req } from "@nestjs/common";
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
    productId: z.string().uuid(),
    affiliateCode: z.string().trim().min(1).max(100).optional(),
  })
  .strict();
export const billingObligationSchema = z
  .object({ purpose: z.enum(["SUBSCRIPTION_RENEWAL", "FUNDED_UNLOCK"]) })
  .strict();
const empty = z.object({}).strict();
@Controller("billing")
export class BillingApiController {
  private readonly config = loadApiConfig();
  constructor(
    @Inject(WeeklyBillingService) private readonly billing: WeeklyBillingService,
    @Inject(InitiateBillingPayment) private readonly initiation: InitiateBillingPayment,
    @Inject(TraderAuthService) private readonly auth: TraderAuthService,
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
  @Post("subscriptions")
  async purchase(
    @Body(new ZodValidationPipe(weeklyPurchaseSchema)) input: z.infer<typeof weeklyPurchaseSchema>,
    @Headers("idempotency-key") key: string | undefined,
    @Req() request: BrowserRequest,
  ) {
    const principal = await this.principal(request, true);
    if (!key?.trim() || key.length > 200) throw new Error("IDEMPOTENCY_KEY_REQUIRED");
    return {
      data: await this.billing.purchase({
        userId: principal.subjectId,
        productId: input.productId,
        idempotencyKey: key,
        ...(input.affiliateCode === undefined ? {} : { affiliateCode: input.affiliateCode }),
      }),
    };
  }
  @Post("subscriptions/:id/obligations")
  async obligation(
    @Param("id", new ZodValidationPipe(z.string().uuid())) id: string,
    @Body(new ZodValidationPipe(billingObligationSchema))
    input: z.infer<typeof billingObligationSchema>,
    @Headers("idempotency-key") key: string | undefined,
    @Req() request: BrowserRequest,
  ) {
    const principal = await this.principal(request, true);
    if (!key?.trim() || key.length > 200) throw new Error("IDEMPOTENCY_KEY_REQUIRED");
    return {
      data: await this.billing.createPaymentObligation({
        userId: principal.subjectId,
        subscriptionId: id,
        purpose: input.purpose,
        idempotencyKey: key,
      }),
    };
  }
  @Post("obligations/:id/payments")
  async payment(
    @Param("id", new ZodValidationPipe(z.string().uuid())) id: string,
    @Body(new ZodValidationPipe(empty)) _input: z.infer<typeof empty>,
    @Headers("idempotency-key") key: string | undefined,
    @Req() request: BrowserRequest,
  ) {
    const principal = await this.principal(request, true);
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
    @Param("id", new ZodValidationPipe(z.string().uuid())) id: string,
    @Req() request: BrowserRequest,
  ) {
    const principal = await this.principal(request);
    return { data: await this.initiation.status(principal.subjectId, id) };
  }
  @Get("subscriptions/:id/eligibility")
  async eligibility(
    @Param("id", new ZodValidationPipe(z.string().uuid())) id: string,
    @Req() request: BrowserRequest,
  ) {
    const principal = await this.principal(request);
    return { data: await this.billing.eligibility(principal.subjectId, id) };
  }
}
