import { Controller, Get, Inject, Param, Query, Req } from "@nestjs/common";
import { z } from "zod";
import { parseCookies, type BrowserRequest } from "../../auth/shared/index.js";
import { TraderAuthService } from "../../auth/trader/index.js";
import { ZodValidationPipe } from "../../../platform/http/zod-validation.pipe.js";
import { AUTH_COOKIES } from "../../../platform/security/auth-surface.js";
import { ChallengeReadUseCases } from "../application/index.js";
import { challengeFiltersSchema, type ChallengeFilters } from "./challenge-api.schemas.js";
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
@Controller()
export class ChallengeApiController {
  constructor(
    @Inject(ChallengeReadUseCases) private readonly challenges: ChallengeReadUseCases,
    @Inject(TraderAuthService) private readonly traderAuth: TraderAuthService,
  ) {}

  private async principal(request: HttpRequest) {
    const access = parseCookies(request.headers["cookie"])[AUTH_COOKIES.TRADER.access];
    if (access === undefined) throw new Error("AUTHENTICATION_REQUIRED");
    return this.traderAuth.authenticate(access);
  }

  @Get("challenges")
  async list(
    @Query(new ZodValidationPipe(challengeFiltersSchema)) filters: ChallengeFilters,
    @Req() request: HttpRequest,
  ) {
    const principal = await this.principal(request);
    return envelope(
      request,
      await this.challenges.list({
        userId: principal.subjectId,
        ...(filters.status === undefined ? {} : { status: filters.status }),
        ...(filters.model === undefined ? {} : { model: filters.model }),
        ...(filters.phase === undefined ? {} : { phase: filters.phase }),
        ...(filters.from === undefined ? {} : { from: filters.from }),
        ...(filters.to === undefined ? {} : { to: filters.to }),
        ...(filters.displayId === undefined ? {} : { displayId: filters.displayId }),
      }),
    );
  }

  @Get("challenges/:challengeId")
  async detail(
    @Param("challengeId", new ZodValidationPipe(z.string().uuid())) challengeId: string,
    @Req() request: HttpRequest,
  ) {
    const principal = await this.principal(request);
    return envelope(request, await this.challenges.detail(principal.subjectId, challengeId));
  }

  @Get("challenges/:challengeId/phases")
  async phases(
    @Param("challengeId", new ZodValidationPipe(z.string().uuid())) challengeId: string,
    @Req() request: HttpRequest,
  ) {
    const principal = await this.principal(request);
    return envelope(request, await this.challenges.phases(principal.subjectId, challengeId));
  }

  @Get("challenge-phases/:phaseId")
  async phase(
    @Param("phaseId", new ZodValidationPipe(z.string().uuid())) phaseId: string,
    @Req() request: HttpRequest,
  ) {
    const principal = await this.principal(request);
    return envelope(request, await this.challenges.phase(principal.subjectId, phaseId));
  }

  @Get("challenge-phases/:phaseId/progress")
  async progress(
    @Param("phaseId", new ZodValidationPipe(z.string().uuid())) phaseId: string,
    @Req() request: HttpRequest,
  ) {
    const principal = await this.principal(request);
    return envelope(request, await this.challenges.progress(principal.subjectId, phaseId));
  }
}
