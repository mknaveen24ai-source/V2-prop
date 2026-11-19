/**
 * Own-account affiliate routes (PV-ROLLING-MODEL-002 design 6): balance and withdrawal requests of
 * the authenticated trader. Unregistered until Phase 9 (`RBS-INERT-1`).
 *
 * A request reserves commission that has already been recognized; it never sends funds (finance
 * records transfer evidence through the Admin API). Trader cookie, CSRF/Origin, rate limit, password
 * re-entry (as for every payout request) and the checkout jurisdiction gate precede the service. The
 * wallet is stored encrypted and is never echoed: responses carry network, asset and a hash tail.
 */
import { Body, Controller, Get, Headers, Inject, Post, Req } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { ZodValidationPipe } from "../../platform/http/zod-validation.pipe.js";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { AUTH_COOKIES } from "../../platform/security/auth-surface.js";
import { assertCsrf } from "../../platform/security/origin-csrf.js";
import { headerValue, parseCookies, type BrowserRequest } from "../auth/shared/index.js";
import { TraderAuthService } from "../auth/trader/index.js";
import { COMPLIANCE_GATES, type ComplianceGates } from "../compliance/infrastructure/index.js";
import { toHttpError } from "./affiliate-http-errors.js";
import { AffiliateWithdrawalService } from "./affiliate-withdrawal-service.js";
import {
  IDEMPOTENCY_KEY_PATTERN,
  ownWithdrawalSchema,
  type OwnWithdrawalInput,
} from "./affiliate.schemas.js";
import { TraderRoute } from "../../platform/security/route-audience.js";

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
@Controller("affiliate")
export class AffiliateWithdrawalController {
  private readonly config = loadApiConfig();

  constructor(
    @Inject(AffiliateWithdrawalService) private readonly withdrawals: AffiliateWithdrawalService,
    @Inject(TraderAuthService) private readonly auth: TraderAuthService,
    @Inject(RuntimeClients) private readonly clients: RuntimeClients,
    // Required on purpose: a module that composes this controller without the gate fails at boot
    // instead of silently skipping the jurisdiction check.
    @Inject(COMPLIANCE_GATES) private readonly gates: ComplianceGates,
  ) {}

  private async principal(request: HttpRequest, mutation: boolean) {
    const cookies = parseCookies(request.headers["cookie"]);
    if (mutation)
      assertCsrf({
        origin: headerValue(request.headers["origin"]),
        allowedOrigins: this.config.corsAllowedOrigins,
        cookieToken: cookies[this.config.cookies.csrfCookieName],
        headerToken: headerValue(request.headers["x-csrf-token"]),
      });
    const access = cookies[AUTH_COOKIES.TRADER.access];
    if (access === undefined) throw new Error("AUTHENTICATION_REQUIRED");
    return this.auth.authenticate(access);
  }

  @Get("balance")
  async balance(@Req() request: HttpRequest) {
    const principal = await this.principal(request, false);
    return envelope(request, await this.withdrawals.balanceForUser(principal.subjectId));
  }

  @Get("withdrawals")
  async list(@Req() request: HttpRequest) {
    const principal = await this.principal(request, false);
    return envelope(request, await this.withdrawals.listForUser(principal.subjectId));
  }

  @Post("withdrawals")
  async request(
    @Body(new ZodValidationPipe(ownWithdrawalSchema)) input: OwnWithdrawalInput,
    @Headers("idempotency-key") key: string | undefined,
    @Req() request: HttpRequest,
  ) {
    const principal = await this.principal(request, true);
    await this.auth.rateLimitRequest("payout-request", request.ip, principal.subjectId);
    if (key === undefined || !IDEMPOTENCY_KEY_PATTERN.test(key))
      throw new Error("IDEMPOTENCY_KEY_REQUIRED");
    const verified = await this.auth.verifyPasswordReentry(principal.subjectId, input.password, {
      ip: request.ip,
      sessionId: principal.sessionId,
    });
    if (!verified) throw new Error("PAYOUT_PASSWORD_REENTRY_REQUIRED");
    await this.gates.assertCheckoutAllowed(this.clients.database, {
      userId: principal.subjectId,
      ip: request.ip,
    });
    try {
      const result = await this.withdrawals.request(principal.subjectId, {
        amount: input.amount,
        destination: input.destination,
        idempotencyKey: key,
      });
      return envelope(request, result);
    } catch (error: unknown) {
      throw toHttpError(error);
    }
  }
}
