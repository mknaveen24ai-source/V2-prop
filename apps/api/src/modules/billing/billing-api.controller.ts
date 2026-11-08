/**
 * RETIRED (Phase 9): this controller is no longer registered by any module. The rolling controllers
 * (`RollingBillingController`, `BillingPaymentController`) own every `/billing/*` write route, so the
 * legacy issuance routes (`POST /billing/subscriptions`, `/subscriptions/:id/obligations`,
 * `/subscriptions/:id/eligibility`, `/coupons/preview`) are unreachable. It stays, with its own-host
 * HTTP tests, as documentation of the legacy contract until Phase 10 deletes it.
 */
import { postgresUuidSchema } from "../commerce/presentation/postgres-uuid.schema.js";
import { couponPreviewSchema } from "../coupons/coupon.schemas.js";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import {
  RedisSecurityCoordinator,
  assertRateLimit,
  rateLimitFingerprint,
} from "../../platform/security/redis-security.js";
import { Body, Controller, Get, Headers, Inject, Param, Post, Req } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { z } from "zod";
import { ZodValidationPipe } from "../../platform/http/zod-validation.pipe.js";
import { AUTH_COOKIES } from "../../platform/security/auth-surface.js";
import { assertCsrf } from "../../platform/security/origin-csrf.js";
import { headerValue, parseCookies, type BrowserRequest } from "../auth/shared/index.js";
import { TraderAuthService } from "../auth/trader/index.js";
import { COMPLIANCE_GATES, type ComplianceGates } from "../compliance/infrastructure/index.js";
import { PolicyService } from "../policies/application/index.js";
import { checkoutAcceptanceRequired } from "../policies/domain/index.js";
import { WeeklyBillingService } from "./weekly-billing-service.js";
import { InitiateBillingPayment } from "./initiate-billing-payment.js";

export const weeklyPurchaseSchema = z
  .object({
    productId: postgresUuidSchema,
    affiliateCode: z.string().trim().min(1).max(100).optional(),
    couponCode: z.string().trim().min(3).max(64).optional(),
    couponVersion: z.string().regex(/^\d+$/).optional(),
    // D-49: the single "Terms, Refund Policy and Risk Disclosure" checkbox. The server refuses a
    // purchase unless this is exactly true (stable code POLICY_CHECKOUT_ACCEPTANCE_REQUIRED).
    acceptCheckoutPolicies: z.boolean().optional(),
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
    // Required on purpose: if a module composes this controller without them, boot fails instead of
    // silently skipping the checkout country gate (F-03) and the acceptance record (D-49).
    @Inject(RuntimeClients) private readonly clients: RuntimeClients,
    @Inject(COMPLIANCE_GATES) private readonly gates: ComplianceGates,
    @Inject(PolicyService) private readonly policies: PolicyService,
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
  /** F-03: profile, latest KYC and IP country at checkout and when paying (server-side, D-08). */
  private async assertJurisdiction(userId: string, ip: string | undefined): Promise<void> {
    await this.gates.assertCheckoutAllowed(this.clients.database, { userId, ip });
  }
  private async couponRate(userId: string) {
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
    if (input.acceptCheckoutPolicies !== true) throw checkoutAcceptanceRequired();
    await this.assertJurisdiction(principal.subjectId, request.ip);
    if (input.couponCode !== undefined) await this.couponRate(principal.subjectId);
    // L-03 / D-49: evidence of the versions the buyer accepted, recorded when the purchase is submitted.
    await this.policies.recordCheckoutAcceptances(principal.subjectId, true, {
      ip: request.ip,
      userAgent: headerValue(request.headers["user-agent"]),
    });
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
    await this.assertJurisdiction(principal.subjectId, request.ip);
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
