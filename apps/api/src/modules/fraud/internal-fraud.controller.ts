import { Controller, Headers, HttpCode, Inject, Post, UseGuards } from "@nestjs/common";
import { InternalServiceGuard } from "../../platform/security/internal-service.guard.js";
import { loadApiConfig } from "@propfirm/config/server";
import { isInternalServiceAuthorized } from "@propfirm/shared/auth";
import { FraudScanService } from "./fraud-scan.service.js";
import { InternalRoute } from "../../platform/security/route-audience.js";

/** Worker-triggered F-01 scan: signals that need the API's keys, then linkage and the
 * funded-capital cap. Authenticated like every internal route: the shared service secret, and
 * never a browser (an Origin header is refused). */
@InternalRoute()
@UseGuards(InternalServiceGuard)
@Controller("internal/fraud")
export class InternalFraudController {
  private readonly config = loadApiConfig();

  constructor(@Inject(FraudScanService) private readonly scans: FraudScanService) {}

  @Post("identity-scan")
  @HttpCode(200)
  async identityScan(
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
    return Object.freeze({ data: await this.scans.runIdentityScan() });
  }
}
