import { Controller, Header, Headers, HttpCode, Param, Post } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import type { ChallengePhaseAttemptId } from "@propfirm/contracts/ids";
import { isInternalServiceAuthorized } from "@propfirm/shared/auth";
import { z } from "zod";
import { ZodValidationPipe } from "../../../platform/http/zod-validation.pipe.js";
import { RequestChallengeCompletionReviewUseCase } from "../application/index.js";
import { InternalRoute } from "../../../platform/security/route-audience.js";

@InternalRoute()
@Controller("internal/challenges")
export class InternalChallengeCompletionController {
  private readonly config = loadApiConfig();

  constructor(private readonly completion: RequestChallengeCompletionReviewUseCase) {}

  @Post("attempts/:attemptId/evaluate-completion")
  @HttpCode(200)
  @Header("cache-control", "no-store")
  async evaluate(
    @Param("attemptId", new ZodValidationPipe(z.string().uuid())) attemptId: string,
    @Headers("authorization") authorization: string | undefined,
    @Headers("origin") origin: string | undefined,
  ) {
    if (
      origin !== undefined ||
      !isInternalServiceAuthorized(authorization, this.config.internal.authSecret)
    ) {
      const error = new Error("Internal service authentication failed") as Error & { code: string };
      error.code = "INTERNAL_AUTHENTICATION_FAILED";
      throw error;
    }
    const result = await this.completion.execute(attemptId as ChallengePhaseAttemptId);
    return Object.freeze({ data: Object.freeze({ type: result.type }) });
  }
}
