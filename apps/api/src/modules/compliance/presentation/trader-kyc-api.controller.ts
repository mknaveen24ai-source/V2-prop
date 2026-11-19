import { Body, Controller, Get, Param, Post, Req } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { z } from "zod";
import { ZodValidationPipe } from "../../../platform/http/zod-validation.pipe.js";
import { AUTH_COOKIES } from "../../../platform/security/auth-surface.js";
import { assertCsrf } from "../../../platform/security/origin-csrf.js";
import { headerValue, parseCookies, type BrowserRequest } from "../../auth/shared/index.js";
import { TraderAuthService } from "../../auth/trader/index.js";
import { DrizzleKycService } from "../infrastructure/index.js";
import { submitKycSchema, type SubmitKycRequest } from "./kyc-api.schemas.js";
import { TraderRoute } from "../../../platform/security/route-audience.js";

interface HttpRequest extends BrowserRequest {
  readonly requestId?: string;
}

@TraderRoute()
@Controller("kyc")
export class TraderKycApiController {
  private readonly config = loadApiConfig();

  constructor(
    private readonly kyc: DrizzleKycService,
    private readonly traderAuth: TraderAuthService,
  ) {}

  private async principal(request: HttpRequest) {
    const access = parseCookies(request.headers["cookie"])[AUTH_COOKIES.TRADER.access];
    if (access === undefined) throw new Error("AUTHENTICATION_REQUIRED");
    return this.traderAuth.authenticate(access);
  }

  @Get()
  async status(@Req() request: HttpRequest) {
    const principal = await this.principal(request);
    return {
      data: await this.kyc.traderStatus(principal.subjectId),
      meta: { requestId: request.requestId ?? "unknown" },
    };
  }

  @Post(":caseId/submissions")
  async submit(
    @Param("caseId", new ZodValidationPipe(z.string().uuid())) caseId: string,
    @Body(new ZodValidationPipe(submitKycSchema)) input: SubmitKycRequest,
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
    await this.traderAuth.rateLimitRequest("kyc-submission", request.ip, principal.subjectId);
    return {
      data: await this.kyc.submit(principal.subjectId, caseId, input, new Date()),
      meta: { requestId: request.requestId ?? "unknown" },
    };
  }
}
