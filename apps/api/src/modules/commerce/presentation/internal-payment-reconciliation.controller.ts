import { WeeklyBillingService } from "../../billing/weekly-billing-service.js";
import { Controller, Headers, HttpCode, Post } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { isInternalServiceAuthorized } from "@propfirm/shared/auth";
import { ReconcilePaymentsUseCase } from "../application/index.js";

@Controller("internal/payments")
export class InternalPaymentReconciliationController {
  private readonly config = loadApiConfig();

  constructor(
    private readonly reconciliation: ReconcilePaymentsUseCase,
    private readonly billing: WeeklyBillingService,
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
    await this.billing.expireDueSubscriptions();
    const result = await this.reconciliation.executeBatch();
    await this.billing.recoverCouponReservations();
    return Object.freeze({ data: result });
  }
}
