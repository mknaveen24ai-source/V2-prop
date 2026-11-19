import { Body, Controller, Get, Headers, Inject, Param, Post, Req } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { z } from "zod";
import { ZodValidationPipe } from "../../platform/http/zod-validation.pipe.js";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { AUTH_COOKIES } from "../../platform/security/auth-surface.js";
import { assertCsrf } from "../../platform/security/origin-csrf.js";
import { headerValue, parseCookies, type BrowserRequest } from "../auth/shared/index.js";
import { TraderAuthService } from "../auth/trader/index.js";
import { postgresUuidSchema } from "../commerce/presentation/postgres-uuid.schema.js";
import { COMPLIANCE_GATES, type ComplianceGates } from "../compliance/infrastructure/index.js";
import { InitiateBillingPayment } from "./initiate-billing-payment.js";
import { TraderRoute } from "../../platform/security/route-audience.js";

const empty = z.object({}).strict();

/**
 * The two payment routes every billing obligation shares (PV-ROLLING-MODEL-002 Phase 9, R13):
 * `POST /billing/obligations/:id/payments` starts or resumes the provider invoice of a DUE
 * obligation and `GET /billing/payments/:id` reads its status. They were part of the legacy
 * the legacy billing controller (deleted in Phase 10); the rolling issuance routes live in
 * `RollingBillingController`. The billing port behind `InitiateBillingPayment` refuses a legacy
 * obligation with `LEGACY_BILLING_RETIRED` before any write.
 */
@TraderRoute()
@Controller("billing")
export class BillingPaymentController {
  private readonly config = loadApiConfig();
  constructor(
    @Inject(InitiateBillingPayment) private readonly initiation: InitiateBillingPayment,
    @Inject(TraderAuthService) private readonly auth: TraderAuthService,
    // Required on purpose: boot fails instead of silently skipping the checkout country gate (F-03).
    @Inject(RuntimeClients) private readonly clients: RuntimeClients,
    @Inject(COMPLIANCE_GATES) private readonly gates: ComplianceGates,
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
    // F-03: profile, latest KYC and IP country when paying (server-side, D-08).
    await this.gates.assertCheckoutAllowed(this.clients.database, {
      userId: principal.subjectId,
      ip: request.ip,
    });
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
}
