import type { Clock } from "@propfirm/shared/time";
import { commerceError } from "../domain/commerce-domain.js";
import type { FulfillPaidChallengeOrderUseCase } from "./fulfill-paid-challenge-order.js";
import type { AdminPaymentFilters, PaymentPersistencePort } from "./payment-ports.js";
import type { ReconcilePaymentsUseCase } from "./reconcile-payments.js";

export class AdminPaymentOperationsUseCases {
  constructor(
    private readonly persistence: PaymentPersistencePort,
    private readonly reconciliation: ReconcilePaymentsUseCase,
    private readonly fulfillment: FulfillPaidChallengeOrderUseCase,
    private readonly clock: Clock,
  ) {}

  list(filters: AdminPaymentFilters): Promise<unknown> {
    return this.persistence.listAdminPayments(filters);
  }

  detail(publicPaymentId: string): Promise<unknown> {
    return this.persistence.getAdminPaymentDetail(publicPaymentId);
  }

  async reconcile(publicPaymentId: string): Promise<unknown> {
    await this.reconciliation.executeOne(publicPaymentId);
    return this.persistence.getAdminPaymentDetail(publicPaymentId);
  }

  async keepInManualReview(input: {
    readonly publicPaymentId: string;
    readonly adminId: string;
    readonly adminSessionId: string;
    readonly reason: string;
  }): Promise<unknown> {
    await this.persistence.keepInManualReview({ ...input, at: this.clock.now() });
    return this.persistence.getAdminPaymentDetail(input.publicPaymentId);
  }

  async retryFulfillment(publicPaymentId: string): Promise<unknown> {
    const payment = await this.persistence.getPaymentByPublicId(publicPaymentId);
    if (payment.status !== "CONFIRMED") {
      throw commerceError(
        "PAYMENT_NOT_AUTHORIZED",
        "Only an authoritatively confirmed payment can retry fulfillment",
      );
    }
    return this.fulfillment.execute(payment.checkoutId, payment.id);
  }
}
