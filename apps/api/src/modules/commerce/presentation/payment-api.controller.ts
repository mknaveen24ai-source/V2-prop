import { Body, Controller, Get, Headers, Inject, Param, Post, Req } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { z } from "zod";
import { ZodValidationPipe } from "../../../platform/http/zod-validation.pipe.js";
import { AUTH_COOKIES } from "../../../platform/security/auth-surface.js";
import { assertCsrf } from "../../../platform/security/origin-csrf.js";
import { headerValue, parseCookies, type BrowserRequest } from "../../auth/shared/index.js";
import { TraderAuthService } from "../../auth/trader/index.js";
import {
  GetChallengePaymentStatusUseCase,
  InitiateChallengePaymentUseCase,
} from "../application/index.js";
import {
  initiateChallengePaymentSchema,
  type InitiateChallengePaymentRequest,
} from "./payment-api.schemas.js";

interface HttpRequest extends BrowserRequest {
  readonly requestId?: string;
}

function envelope(request: HttpRequest, data: unknown) {
  return Object.freeze({
    data,
    meta: Object.freeze({ requestId: request.requestId ?? "unknown" }),
  });
}

@Controller("challenge-checkouts")
export class PaymentApiController {
  private readonly config = loadApiConfig();

  constructor(
    @Inject(InitiateChallengePaymentUseCase)
    private readonly initiation: InitiateChallengePaymentUseCase,
    @Inject(GetChallengePaymentStatusUseCase)
    private readonly status: GetChallengePaymentStatusUseCase,
    @Inject(TraderAuthService) private readonly traderAuth: TraderAuthService,
  ) {}

  private async principal(request: HttpRequest) {
    const access = parseCookies(request.headers["cookie"])[AUTH_COOKIES.TRADER.access];
    if (access === undefined) throw new Error("AUTHENTICATION_REQUIRED");
    return this.traderAuth.authenticate(access);
  }

  @Post(":checkoutId/payments")
  async start(
    @Param("checkoutId", new ZodValidationPipe(z.string().uuid())) checkoutId: string,
    @Body(new ZodValidationPipe(initiateChallengePaymentSchema))
    input: InitiateChallengePaymentRequest,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Req() request: HttpRequest,
  ) {
    const cookies = parseCookies(request.headers["cookie"]);
    assertCsrf({
      origin: headerValue(request.headers["origin"]),
      allowedOrigins: this.config.corsAllowedOrigins,
      cookieToken: cookies[this.config.cookies.csrfCookieName],
      headerToken: headerValue(request.headers["x-csrf-token"]),
    });
    const principal = await this.principal(request);
    if (idempotencyKey === undefined) throw new Error("IDEMPOTENCY_KEY_REQUIRED");
    return envelope(
      request,
      await this.initiation.execute({
        userId: principal.subjectId,
        publicCheckoutId: checkoutId,
        idempotencyKey,
        asset: input.asset,
        network: input.network,
      }),
    );
  }

  @Get(":checkoutId/payment")
  async getStatus(
    @Param("checkoutId", new ZodValidationPipe(z.string().uuid())) checkoutId: string,
    @Req() request: HttpRequest,
  ) {
    const principal = await this.principal(request);
    return envelope(request, await this.status.execute(principal.subjectId, checkoutId));
  }
}
