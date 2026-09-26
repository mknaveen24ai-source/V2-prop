import type { PaymentInvoice } from "@propfirm/providers";
import type { Clock } from "@propfirm/shared/time";
import {
  invoiceBindingMismatch,
  plisioSettlementDecision,
  type PaymentPolicy,
} from "../domain/payment-policy.js";
import type { FulfillPaidChallengeOrderUseCase } from "./fulfill-paid-challenge-order.js";
import type { PaymentPersistencePort, PaymentReconciliationTrigger } from "./payment-ports.js";

export class PaymentSettlementService {
  constructor(
    private readonly persistence: PaymentPersistencePort,
    private readonly fulfillment: FulfillPaidChallengeOrderUseCase,
    private readonly policy: PaymentPolicy,
    private readonly clock: Clock,
  ) {}

  async apply(input: {
    readonly invoice: PaymentInvoice;
    readonly trigger: PaymentReconciliationTrigger;
    readonly eventId?: string;
    readonly claimId?: string;
  }): Promise<boolean> {
    const orderId = input.invoice.orderId;
    if (orderId === null) return false;
    const payment = await this.persistence.findPaymentForInvoice(input.invoice.id, orderId);
    if (payment === null) {
      if (input.eventId !== undefined) {
        await this.persistence.markUnknownDeliveryProcessed(input.eventId, this.clock.now());
      }
      return false;
    }

    const mismatch = invoiceBindingMismatch(payment, input.invoice);
    const providerDecision = plisioSettlementDecision(input.invoice, payment.status);
    const decision =
      mismatch === null
        ? providerDecision
        : {
            targetStatus: "MISMATCH_REVIEW" as const,
            mismatchReason: mismatch,
            authoritativeLateSettlement: false,
          };
    const appliedAt = this.clock.now();
    const active =
      decision.targetStatus === "AWAITING_PAYMENT" ||
      decision.targetStatus === "DETECTED" ||
      decision.targetStatus === "CONFIRMING";
    const preparedFulfillment =
      decision.targetStatus === "CONFIRMED"
        ? await this.fulfillment.prepareTransactionBoundExecution()
        : null;
    await this.persistence.applyProviderObservation({
      eventId: input.eventId ?? null,
      paymentId: payment.id,
      invoice: input.invoice,
      targetStatus: decision.targetStatus,
      mismatchReason: decision.mismatchReason,
      authoritativeLateSettlement: decision.authoritativeLateSettlement,
      trigger: input.trigger,
      ...(input.claimId === undefined ? {} : { claimId: input.claimId }),
      appliedAt,
      nextReconciliationAt: active
        ? new Date(appliedAt.getTime() + this.policy.reconciliationStaleSeconds * 1_000)
        : null,
      ...(preparedFulfillment === null
        ? {}
        : {
            fulfill: (transaction, checkoutId, paymentId) =>
              this.fulfillment.executeInTransaction(
                transaction,
                checkoutId,
                paymentId,
                preparedFulfillment,
              ),
          }),
    });
    return true;
  }
}
