import { Body, Controller, Get, Headers, Inject, Param, Post, Req } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { z } from "zod";
import { ZodValidationPipe } from "../../../platform/http/zod-validation.pipe.js";
import { RuntimeClients } from "../../../platform/infrastructure/runtime-clients.js";
import { AUTH_COOKIES } from "../../../platform/security/auth-surface.js";
import { assertCsrf } from "../../../platform/security/origin-csrf.js";
import { headerValue, parseCookies, type BrowserRequest } from "../../auth/shared/index.js";
import { TraderAuthService } from "../../auth/trader/index.js";
import { COMPLIANCE_GATES, type ComplianceGates } from "../../compliance/infrastructure/index.js";
import { PolicyService } from "../../policies/application/index.js";
import { checkoutAcceptanceRequired } from "../../policies/domain/index.js";
import {
  GetChallengePaymentStatusUseCase,
  InitiateChallengePaymentUseCase,
} from "../application/index.js";
import {
  initiateChallengePaymentSchema,
  type InitiateChallengePaymentRequest,
} from "./payment-api.schemas.js";
import { TraderRoute } from "../../../platform/security/route-audience.js";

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
@Controller("challenge-checkouts")
export class PaymentApiController {
  private readonly config = loadApiConfig();

  constructor(
    @Inject(InitiateChallengePaymentUseCase)
    private readonly initiation: InitiateChallengePaymentUseCase,
    @Inject(GetChallengePaymentStatusUseCase)
    private readonly status: GetChallengePaymentStatusUseCase,
    @Inject(TraderAuthService) private readonly traderAuth: TraderAuthService,
    // Required on purpose (as in `RollingBillingController`): boot fails instead of silently
    // skipping the checkout country gate or the acceptance record (S-16).
    @Inject(RuntimeClients) private readonly clients: RuntimeClients,
    @Inject(COMPLIANCE_GATES) private readonly gates: ComplianceGates,
    @Inject(PolicyService) private readonly policies: PolicyService,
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
    await this.traderAuth.rateLimitRequest("checkout", request.ip, principal.subjectId);
    if (idempotencyKey === undefined) throw new Error("IDEMPOTENCY_KEY_REQUIRED");
    // S-16: the same checks as the rolling purchase: acceptance (D-49), then the country gate,
    // then the acceptance evidence, all before any provider invoice is started.
    if (input.acceptCheckoutPolicies !== true) throw checkoutAcceptanceRequired();
    await this.gates.assertCheckoutAllowed(this.clients.database, {
      userId: principal.subjectId,
      ip: request.ip,
    });
    await this.policies.recordCheckoutAcceptances(principal.subjectId, true, {
      ip: request.ip,
      userAgent: headerValue(request.headers["user-agent"]),
    });
    return envelope(
      request,
      await this.initiation.execute({
        userId: principal.subjectId,
        publicCheckoutId: checkoutId,
        idempotencyKey,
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
