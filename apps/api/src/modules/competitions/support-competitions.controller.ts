import { Controller, Get, Query, Req } from "@nestjs/common";
import { ZodValidationPipe } from "../../platform/http/zod-validation.pipe.js";
import { AUTH_COOKIES } from "../../platform/security/auth-surface.js";
import { headerValue, parseCookies, type BrowserRequest } from "../auth/shared/index.js";
import { SupportAuthService } from "../auth/support/support-auth.service.js";
import {
  supportCompetitionQuerySchema,
  type SupportCompetitionQuery,
} from "./competition.schemas.js";
import { CompetitionService } from "./competition.service.js";
import { SupportRoute } from "../../platform/security/route-audience.js";

interface HttpRequest extends BrowserRequest {
  readonly requestId?: string;
}

@SupportRoute()
@Controller("support-agent/competitions")
export class SupportCompetitionsController {
  constructor(
    private readonly competitions: CompetitionService,
    private readonly auth: SupportAuthService,
  ) {}

  private async principal(request: HttpRequest) {
    const access = parseCookies(request.headers["cookie"])[AUTH_COOKIES.SUPPORT.access];
    if (access === undefined) throw new Error("AUTHENTICATION_REQUIRED");
    const principal = await this.auth.authenticate(access);
    await this.auth.authorize(principal, "context.competition.read");
    return principal;
  }

  @Get()
  async lookup(
    @Query(new ZodValidationPipe(supportCompetitionQuerySchema)) query: SupportCompetitionQuery,
    @Req() request: HttpRequest,
  ) {
    await this.principal(request);
    return Object.freeze({
      data: await this.competitions.supportLookup(query),
      meta: Object.freeze({
        requestId: request.requestId ?? "unknown",
        correlationId: headerValue(request.headers["x-correlation-id"]) ?? null,
        readOnly: true,
      }),
    });
  }
}
