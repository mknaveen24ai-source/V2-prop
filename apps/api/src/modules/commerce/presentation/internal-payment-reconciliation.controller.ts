import { Controller, Headers, HttpCode, Post, UseGuards } from "@nestjs/common";
import { InternalServiceGuard } from "../../../platform/security/internal-service.guard.js";
import { loadApiConfig } from "@propfirm/config/server";
import { isInternalServiceAuthorized } from "@propfirm/shared/auth";
import { SystemClock } from "@propfirm/shared/time";
import { CouponService } from "../../coupons/coupon-service.js";
import {
  ProcessPaymentInboxUseCase,
  ReconcilePaymentsUseCase,
  type PaymentInboxCounts,
  type PaymentReconciliationCounts,
} from "../application/index.js";
import { InternalRoute } from "../../../platform/security/route-audience.js";

/**
 * Response of `POST /internal/payments/reconcile` (frozen DTO, NP-U3): the three legacy top-level
 * counts stay for the Worker's log line; `inbox` and the sweep counts are additive.
 */
export interface PaymentReconcileResult extends PaymentReconciliationCounts {
  readonly inbox: PaymentInboxCounts;
  readonly couponsRecovered: boolean;
}

@InternalRoute()
@UseGuards(InternalServiceGuard)
@Controller("internal/payments")
export class InternalPaymentReconciliationController {
  private readonly config = loadApiConfig();

  constructor(
    private readonly inbox: ProcessPaymentInboxUseCase,
    private readonly reconciliation: ReconcilePaymentsUseCase,
    private readonly coupons: CouponService,
  ) {}

  @Post("reconcile")
  @HttpCode(200)
  async reconcile(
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
    // The lifecycle sweep (`POST /internal/account-lifecycle/sweep`) replaced the legacy calendar
    // expiry that used to run first here (Phase 9). Each step runs even when an earlier one fails,
    // so a provider outage while draining the inbox never stalls reconciliation or coupon recovery;
    // the first failure is rethrown afterwards (the Worker logs it and retries on the next tick).
    const state: { failure: unknown } = { failure: null };
    const attempt = async <T>(step: () => Promise<T>): Promise<T | null> => {
      try {
        return await step();
      } catch (error: unknown) {
        state.failure ??= error;
        return null;
      }
    };
    const inbox = await attempt(() => this.inbox.executeBatch());
    const payments = await attempt(() => this.reconciliation.executeBatch());
    const couponsRecovered =
      (await attempt(async () => {
        await this.coupons.recover(new SystemClock().now());
        return true;
      })) === true;
    if (state.failure !== null) {
      throw state.failure instanceof Error
        ? state.failure
        : new Error("PAYMENT_RECONCILIATION_FAILED");
    }
    const result: PaymentReconcileResult = Object.freeze({
      ...(payments as PaymentReconciliationCounts),
      inbox: inbox as PaymentInboxCounts,
      couponsRecovered,
    });
    return Object.freeze({ data: result });
  }
}
