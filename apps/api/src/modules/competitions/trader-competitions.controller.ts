import { Body, Controller, Get, Headers, Param, Post, Query, Req } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { z } from "zod";
import { ZodValidationPipe } from "../../platform/http/zod-validation.pipe.js";
import { AUTH_COOKIES } from "../../platform/security/auth-surface.js";
import { assertCsrf } from "../../platform/security/origin-csrf.js";
import { TraderAuthService } from "../auth/trader/trader-auth.service.js";
import { headerValue, parseCookies, type BrowserRequest } from "../auth/shared/index.js";
import {
  competitionListQuerySchema,
  joinCompetitionSchema,
  leaderboardQuerySchema,
  type CompetitionListQuery,
  type LeaderboardQuery,
} from "./competition.schemas.js";
import { CompetitionService } from "./competition.service.js";
import { TraderRoute } from "../../platform/security/route-audience.js";

interface HttpRequest extends BrowserRequest {
  readonly requestId?: string;
}

const competitionReference = z.string().trim().min(3).max(100);

function envelope(request: HttpRequest, data: unknown) {
  return Object.freeze({
    data,
    meta: Object.freeze({ requestId: request.requestId ?? "unknown" }),
  });
}

function idempotencyKey(value: string | undefined): string {
  if (value === undefined || value.trim().length < 8 || value.length > 200) {
    throw new Error("IDEMPOTENCY_KEY_REQUIRED");
  }
  return value.trim();
}

@TraderRoute()
@Controller("competitions")
export class TraderCompetitionsController {
  private readonly config = loadApiConfig();

  constructor(
    private readonly competitions: CompetitionService,
    private readonly auth: TraderAuthService,
  ) {}

  private async principal(request: HttpRequest) {
    const access = parseCookies(request.headers["cookie"])[AUTH_COOKIES.TRADER.access];
    if (access === undefined) throw new Error("AUTHENTICATION_REQUIRED");
    return this.auth.authenticate(access);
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

  @Get()
  async list(
    @Query(new ZodValidationPipe(competitionListQuerySchema)) query: CompetitionListQuery,
    @Req() request: HttpRequest,
  ) {
    await this.principal(request);
    return envelope(request, await this.competitions.listForTrader(query));
  }

  @Get("rewards/me")
  async rewards(@Req() request: HttpRequest) {
    const principal = await this.principal(request);
    return envelope(request, await this.competitions.myAwards(principal.subjectId));
  }

  @Get(":competitionId")
  async detail(
    @Param("competitionId", new ZodValidationPipe(competitionReference)) competitionId: string,
    @Req() request: HttpRequest,
  ) {
    await this.principal(request);
    return envelope(request, await this.competitions.detail(competitionId));
  }

  @Get(":competitionId/rules")
  async rules(
    @Param("competitionId", new ZodValidationPipe(competitionReference)) competitionId: string,
    @Req() request: HttpRequest,
  ) {
    await this.principal(request);
    const detail = await this.competitions.detail(competitionId);
    return envelope(request, { competitionId, rules: detail.rules });
  }

  @Get(":competitionId/leaderboard")
  async leaderboard(
    @Param("competitionId", new ZodValidationPipe(competitionReference)) competitionId: string,
    @Query(new ZodValidationPipe(leaderboardQuerySchema)) query: LeaderboardQuery,
    @Req() request: HttpRequest,
  ) {
    await this.principal(request);
    return envelope(request, await this.competitions.leaderboard(competitionId, query));
  }

  @Get(":competitionId/leaderboard/me")
  async leaderboardMe(
    @Param("competitionId", new ZodValidationPipe(competitionReference)) competitionId: string,
    @Req() request: HttpRequest,
  ) {
    const principal = await this.principal(request);
    return envelope(
      request,
      await this.competitions.leaderboardAroundMe(competitionId, principal.subjectId),
    );
  }

  @Get(":competitionId/entry")
  async entry(
    @Param("competitionId", new ZodValidationPipe(competitionReference)) competitionId: string,
    @Req() request: HttpRequest,
  ) {
    const principal = await this.principal(request);
    return envelope(request, await this.competitions.myEntry(principal.subjectId, competitionId));
  }

  @Get(":competitionId/my-entry")
  async myEntry(
    @Param("competitionId", new ZodValidationPipe(competitionReference)) competitionId: string,
    @Req() request: HttpRequest,
  ) {
    const principal = await this.principal(request);
    return envelope(request, await this.competitions.myEntry(principal.subjectId, competitionId));
  }

  @Post(":competitionId/join")
  async join(
    @Param("competitionId", new ZodValidationPipe(competitionReference)) competitionId: string,
    @Body(new ZodValidationPipe(joinCompetitionSchema)) _input: Record<string, never>,
    @Headers("idempotency-key") key: string | undefined,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.principal(request);
    await this.auth.rateLimit(
      "competition-join",
      principal.subjectId,
      competitionId,
      request.ip ?? "unknown",
    );
    return envelope(
      request,
      await this.competitions.join(principal.subjectId, competitionId, idempotencyKey(key)),
    );
  }

  @Post(":competitionId/register")
  async register(
    @Param("competitionId", new ZodValidationPipe(competitionReference)) competitionId: string,
    @Body(new ZodValidationPipe(joinCompetitionSchema)) _input: Record<string, never>,
    @Headers("idempotency-key") key: string | undefined,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.principal(request);
    await this.auth.rateLimit(
      "competition-join",
      principal.subjectId,
      competitionId,
      request.ip ?? "unknown",
    );
    return envelope(
      request,
      await this.competitions.join(principal.subjectId, competitionId, idempotencyKey(key)),
    );
  }
}
