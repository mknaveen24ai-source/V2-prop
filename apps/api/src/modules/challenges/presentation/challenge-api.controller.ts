import { Body, Controller, Get, Headers, Inject, Param, Post, Query, Req } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { z } from "zod";
import { parseCookies, type BrowserRequest } from "../../auth/shared/index.js";
import { TraderAuthService } from "../../auth/trader/index.js";
import { ZodValidationPipe } from "../../../platform/http/zod-validation.pipe.js";
import { AUTH_COOKIES } from "../../../platform/security/auth-surface.js";
import { assertCsrf } from "../../../platform/security/origin-csrf.js";
import { headerValue } from "../../auth/shared/index.js";
import { ChallengeReadUseCases, CreateChallengeResetOrderUseCase } from "../application/index.js";
import {
  challengeFiltersSchema,
  createChallengeResetOrderSchema,
  type ChallengeFilters,
  type CreateChallengeResetOrderRequest,
} from "./challenge-api.schemas.js";

interface HttpRequest extends BrowserRequest {
  readonly requestId?: string;
}

function envelope(request: HttpRequest, data: unknown) {
  return Object.freeze({
    data,
    meta: Object.freeze({ requestId: request.requestId ?? "unknown" }),
  });
}

@Controller()
export class ChallengeApiController {
  private readonly config = loadApiConfig();

  constructor(
    @Inject(ChallengeReadUseCases) private readonly challenges: ChallengeReadUseCases,
    @Inject(CreateChallengeResetOrderUseCase)
    private readonly resetOrders: CreateChallengeResetOrderUseCase,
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

  @Post("challenge-phases/:phaseId/reset-order")
  async createResetOrder(
    @Param("phaseId", new ZodValidationPipe(z.string().uuid())) phaseId: string,
    @Body(new ZodValidationPipe(createChallengeResetOrderSchema))
    _input: CreateChallengeResetOrderRequest,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.principal(request);
    if (idempotencyKey === undefined || idempotencyKey.trim().length === 0) {
      throw new Error("IDEMPOTENCY_KEY_REQUIRED");
    }
    return envelope(
      request,
      await this.resetOrders.execute({
        userId: principal.subjectId,
        phaseId,
        idempotencyKey,
      }),
    );
  }
}
