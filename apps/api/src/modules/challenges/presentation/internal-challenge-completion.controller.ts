import { Controller, Header, Headers, HttpCode, Param, Post, UseGuards } from "@nestjs/common";
import { InternalServiceGuard } from "../../../platform/security/internal-service.guard.js";
import { loadApiConfig } from "@propfirm/config/server";
import type { ChallengePhaseAttemptId } from "@propfirm/contracts/ids";
import { isInternalServiceAuthorized } from "@propfirm/shared/auth";
import { z } from "zod";
import { ZodValidationPipe } from "../../../platform/http/zod-validation.pipe.js";
import { RequestChallengeCompletionReviewUseCase } from "../application/index.js";
import { InternalRoute } from "../../../platform/security/route-audience.js";

@InternalRoute()
@UseGuards(InternalServiceGuard)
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
    // Defence in depth: InternalServiceGuard (S-13) authenticates first; keep both rules identical.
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
