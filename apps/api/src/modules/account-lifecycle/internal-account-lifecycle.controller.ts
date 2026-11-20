import { Body, Controller, Header, Headers, HttpCode, Post, UseGuards } from "@nestjs/common";
import { InternalServiceGuard } from "../../platform/security/internal-service.guard.js";
import { loadApiConfig } from "@propfirm/config/server";
import { isInternalServiceAuthorized } from "@propfirm/shared/auth";
import { z } from "zod";
import { ZodValidationPipe } from "../../platform/http/zod-validation.pipe.js";
import { AccountLifecycleService } from "./account-lifecycle-service.js";
import { InternalRoute } from "../../platform/security/route-audience.js";

const sweepBodySchema = z.object({ limit: z.number().int().min(1).max(100).default(50) }).strict();

/** Staged for Phase 9; the Worker calls this with the internal service secret. */
@InternalRoute()
@UseGuards(InternalServiceGuard)
@Controller("internal/account-lifecycle")
export class InternalAccountLifecycleController {
  private readonly config = loadApiConfig();

  constructor(private readonly lifecycle: AccountLifecycleService) {}

  @Post("sweep")
  @HttpCode(200)
  @Header("cache-control", "no-store")
  async sweep(
    @Body(new ZodValidationPipe(sweepBodySchema)) body: z.infer<typeof sweepBodySchema>,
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
    return Object.freeze({ data: await this.lifecycle.sweep(body.limit) });
  }
}
