import { Controller, Header, Headers, HttpCode, Post, UseGuards } from "@nestjs/common";
import { InternalServiceGuard } from "../../../platform/security/internal-service.guard.js";
import { loadApiConfig } from "@propfirm/config/server";
import { isInternalServiceAuthorized } from "@propfirm/shared/auth";
import { PrivacyService } from "../infrastructure/privacy.service.js";
import { InternalRoute } from "../../../platform/security/route-audience.js";

/** L-02: the Worker's trigger for export building, expiry and KYC retention (service-to-service only). */
@InternalRoute()
@UseGuards(InternalServiceGuard)
@Controller("internal/privacy")
export class InternalPrivacyController {
  private readonly config = loadApiConfig();

  constructor(private readonly privacy: PrivacyService) {}

  @Post("process")
  @HttpCode(200)
  @Header("cache-control", "no-store")
  async process(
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
    return Object.freeze({ data: await this.privacy.processBatch() });
  }
}
