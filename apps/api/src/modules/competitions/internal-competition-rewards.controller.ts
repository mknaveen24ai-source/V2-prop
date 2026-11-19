import { Controller, Header, Headers, HttpCode, Param, Post } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { isInternalServiceAuthorized } from "@propfirm/shared/auth";
import { z } from "zod";
import { ZodValidationPipe } from "../../platform/http/zod-validation.pipe.js";
import { CompetitionFreeChallengeService } from "./competition-free-challenge.service.js";
import { InternalRoute } from "../../platform/security/route-audience.js";

function authenticationError(): Error & { code: string } {
  const error = new Error("Internal service authentication failed") as Error & { code: string };
  error.code = "INTERNAL_AUTHENTICATION_FAILED";
  return error;
}

@InternalRoute()
@Controller("internal/competitions")
export class InternalCompetitionRewardsController {
  private readonly config = loadApiConfig();

  constructor(private readonly rewards: CompetitionFreeChallengeService) {}

  @Post("awards/:awardId/fulfill-free-challenge")
  @HttpCode(200)
  @Header("cache-control", "no-store")
  async fulfillFreeChallenge(
    @Param("awardId", new ZodValidationPipe(z.string().uuid())) awardId: string,
    @Headers("authorization") authorization: string | undefined,
    @Headers("origin") origin: string | undefined,
  ) {
    if (
      origin !== undefined ||
      !isInternalServiceAuthorized(authorization, this.config.internal.authSecret)
    ) {
      throw authenticationError();
    }
    return Object.freeze({ data: await this.rewards.fulfill(awardId) });
  }
}
