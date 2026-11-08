import { Controller, Headers, HttpCode, Post } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { isInternalServiceAuthorized } from "@propfirm/shared/auth";
import { SystemClock } from "@propfirm/shared/time";
import { CouponService } from "../../coupons/coupon-service.js";
import { ReconcilePaymentsUseCase } from "../application/index.js";

@Controller("internal/payments")
export class InternalPaymentReconciliationController {
  private readonly config = loadApiConfig();

  constructor(
    private readonly reconciliation: ReconcilePaymentsUseCase,
    private readonly coupons: CouponService,
  ) {}

  @Post("reconcile")
  @HttpCode(200)
  async reconcile(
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
    // The lifecycle sweep (`POST /internal/account-lifecycle/sweep`) replaced the legacy calendar
    // expiry that used to run first here (Phase 9).
    const result = await this.reconciliation.executeBatch();
    await this.coupons.recover(new SystemClock().now());
    return Object.freeze({ data: result });
  }
}
