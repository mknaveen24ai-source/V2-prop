import { Body, Controller, Get, Inject, Post, Req } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { ZodValidationPipe } from "../../../platform/http/zod-validation.pipe.js";
import { AUTH_COOKIES } from "../../../platform/security/auth-surface.js";
import { assertCsrf } from "../../../platform/security/origin-csrf.js";
import { headerValue, parseCookies, type BrowserRequest } from "../../auth/shared/index.js";
import { TraderAuthService } from "../../auth/trader/index.js";
import { PolicyService } from "../application/index.js";
import { acceptPoliciesSchema, type AcceptPoliciesRequest } from "./policy-api.schemas.js";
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

/** Re-acceptance (D-09). These routes stay reachable while acceptance is outstanding. */
@TraderRoute()
@Controller("me/policies")
export class TraderPolicyApiController {
  private readonly config = loadApiConfig();

  constructor(
    @Inject(PolicyService) private readonly policies: PolicyService,
    @Inject(TraderAuthService) private readonly traderAuth: TraderAuthService,
  ) {}

  private async principal(request: HttpRequest) {
    const access = parseCookies(request.headers["cookie"])[AUTH_COOKIES.TRADER.access];
    if (access === undefined) throw new Error("AUTHENTICATION_REQUIRED");
    return this.traderAuth.authenticate(access);
  }

  @Get()
  async status(@Req() request: HttpRequest) {
    const principal = await this.principal(request);
    return envelope(request, await this.policies.traderStatus(principal.subjectId));
  }

  @Post("accept")
  async accept(
    @Body(new ZodValidationPipe(acceptPoliciesSchema)) input: AcceptPoliciesRequest,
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
    await this.traderAuth.rateLimitRequest("policy-accept", request.ip, principal.subjectId);
    return envelope(
      request,
      await this.policies.acceptCurrent(principal.subjectId, input.documentIds, {
        ip: request.ip,
        userAgent: headerValue(request.headers["user-agent"]),
      }),
    );
  }
}
