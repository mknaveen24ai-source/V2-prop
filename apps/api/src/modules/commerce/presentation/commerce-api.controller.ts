import { Body, Controller, Get, Headers, Inject, Param, Post, Query, Req } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import type { ChallengeProductId, UserId } from "@propfirm/contracts/ids";
import { ZodValidationPipe } from "../../../platform/http/zod-validation.pipe.js";
import { AUTH_COOKIES } from "../../../platform/security/auth-surface.js";
import { assertCsrf } from "../../../platform/security/origin-csrf.js";
import { parseCookies, headerValue, type BrowserRequest } from "../../auth/shared/index.js";
import { TraderAuthService } from "../../auth/trader/index.js";
import { CommerceApiUseCases } from "../application/index.js";
import {
  affiliateValidationSchema,
  challengeOrderFiltersSchema,
  couponValidationSchema,
  createChallengeOrderSchema,
  type AffiliateValidationRequest,
  type ChallengeOrderFilters,
  type CouponValidationRequest,
  type CreateChallengeOrderRequest,
} from "./commerce-api.schemas.js";
import { postgresUuidSchema } from "./postgres-uuid.schema.js";
import { Public, TraderRoute } from "../../../platform/security/route-audience.js";

interface HttpRequest extends BrowserRequest {
  readonly requestId?: string;
}

function envelope(request: HttpRequest, data: unknown) {
  return Object.freeze({
    data,
    meta: Object.freeze({ requestId: request.requestId ?? "unknown" }),
  });
}

@TraderRoute()
@Controller()
export class CommerceApiController {
  private readonly config = loadApiConfig();

  constructor(
    @Inject(CommerceApiUseCases) private readonly commerce: CommerceApiUseCases,
    @Inject(TraderAuthService) private readonly traderAuth: TraderAuthService,
  ) {}

  private async principal(request: HttpRequest) {
    const access = parseCookies(request.headers["cookie"])[AUTH_COOKIES.TRADER.access];
    if (access === undefined) throw new Error("AUTHENTICATION_REQUIRED");
    return this.traderAuth.authenticate(access);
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

  @Public("Visitors browse the challenge product catalog before they sign up.")
  @Get("challenge-products")
  async products(@Req() request: HttpRequest) {
    return envelope(request, await this.commerce.listProducts());
  }

  @Public("Visitors browse the challenge product catalog before they sign up.")
  @Get("challenge-products/:id")
  async product(
    @Param("id", new ZodValidationPipe(postgresUuidSchema)) id: string,
    @Req() request: HttpRequest,
  ) {
    return envelope(request, await this.commerce.getProduct(id));
  }

  @Post("checkout/coupon/validate")
  async validateCoupon(
    @Body(new ZodValidationPipe(couponValidationSchema)) input: CouponValidationRequest,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.principal(request);
    return envelope(
      request,
      await this.commerce.validateCoupon({
        userId: principal.subjectId,
        productId: input.challengeProductId,
        couponCode: input.couponCode,
        evaluatedAt: new Date(),
      }),
    );
  }

  @Post("checkout/affiliate/validate")
  async validateAffiliate(
    @Body(new ZodValidationPipe(affiliateValidationSchema)) input: AffiliateValidationRequest,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    await this.principal(request);
    return envelope(
      request,
      await this.commerce.validateAffiliate({
        productId: input.challengeProductId,
        affiliateCode: input.affiliateCode,
      }),
    );
  }

  @Post("challenge-orders")
  async createOrder(
    @Body(new ZodValidationPipe(createChallengeOrderSchema)) input: CreateChallengeOrderRequest,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.principal(request);
    await this.traderAuth.rateLimitRequest("checkout", request.ip, principal.subjectId);
    if (idempotencyKey === undefined || idempotencyKey.trim().length === 0) {
      throw new Error("IDEMPOTENCY_KEY_REQUIRED");
    }
    return envelope(
      request,
      await this.commerce.createChallengeOrder({
        userId: principal.subjectId as UserId,
        idempotencyKey,
        ...("items" in input
          ? {
              items: input.items.map((item) => ({
                challengeProductId: item.challengeProductId as ChallengeProductId,
                quantity: item.quantity,
              })),
            }
          : {
              challengeProductId: input.challengeProductId as ChallengeProductId,
              quantity: input.quantity,
              ...(input.couponCode === undefined ? {} : { couponCode: input.couponCode }),
              ...(input.affiliateCode === undefined ? {} : { affiliateCode: input.affiliateCode }),
            }),
      }),
    );
  }

  @Get("challenge-orders")
  async orders(
    @Query(new ZodValidationPipe(challengeOrderFiltersSchema)) filters: ChallengeOrderFilters,
    @Req() request: HttpRequest,
  ) {
    const principal = await this.principal(request);
    return envelope(
      request,
      await this.commerce.listOrders({
        userId: principal.subjectId,
        ...(filters.status === undefined ? {} : { status: filters.status }),
        ...(filters.from === undefined ? {} : { from: filters.from }),
        ...(filters.to === undefined ? {} : { to: filters.to }),
      }),
    );
  }

  @Get("challenge-orders/:id")
  async order(@Param("id") id: string, @Req() request: HttpRequest) {
    const principal = await this.principal(request);
    return envelope(request, await this.commerce.getOrder(principal.subjectId, id));
  }
}
