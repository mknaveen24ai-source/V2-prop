import type { BillingPort } from "../../billing/billing-port.js";
import type { PaymentInvoice } from "@propfirm/providers";
import type { Clock } from "@propfirm/shared/time";
import {
  invoiceBindingMismatch,
  plisioSettlementDecision,
  type PaymentPolicy,
} from "../domain/payment-policy.js";
import type { FulfillPaidChallengeOrderUseCase } from "./fulfill-paid-challenge-order.js";
import type { PaymentPersistencePort, PaymentReconciliationTrigger } from "./payment-ports.js";
import type { StandalonePurchaseRetirementPort } from "./standalone-purchase-retirement.js";

export class PaymentSettlementService {
  constructor(
    private readonly persistence: PaymentPersistencePort,
    private readonly fulfillment: FulfillPaidChallengeOrderUseCase,
    private readonly policy: PaymentPolicy,
    private readonly clock: Clock,
    private readonly billing?: BillingPort,
    /** S7-R1: holds a late confirmation of a standalone purchase at the rolling cutover. */
    private readonly standaloneRetirement?: StandalonePurchaseRetirementPort,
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
    const providerDecision =
      payment.billingObligationId && input.invoice.status.trim().toLowerCase() === "completed"
        ? {
            targetStatus: "CONFIRMED" as const,
            mismatchReason: null,
            authoritativeLateSettlement: true,
          }
        : plisioSettlementDecision(input.invoice, payment.status);
    const decision =
      mismatch === null
        ? providerDecision
        : {
            targetStatus: "MISMATCH_REVIEW" as const,
            mismatchReason: mismatch,
            authoritativeLateSettlement: false,
          };
    const appliedAt = this.clock.now();
    // A recovered original invoice can bind validity before settlement; preserve the polling claim.
    if (
      payment.billingObligationId &&
      payment.expiresAt === null &&
      mismatch === null &&
      input.invoice.expiresAt !== null &&
      input.invoice.parentId === null
    ) {
      await this.persistence.bindPaymentInvoice({
        paymentId: payment.id,
        invoice: input.invoice,
        boundAt: appliedAt,
        nextReconciliationAt: new Date(
          appliedAt.getTime() + this.policy.reconciliationStaleSeconds * 1000,
        ),
        ...(input.claimId === undefined ? {} : { claimId: input.claimId }),
      });
    }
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
            fulfill: async (transaction, checkoutId, paymentId, verifiedAt) => {
              if (payment.billingObligationId) {
                if (!this.billing) throw new Error("BILLING_FULFILLMENT_REQUIRED");
                return this.billing.fulfillInTransaction(
                  transaction,
                  paymentId,
                  input.invoice,
                  appliedAt,
                  this.fulfillment,
                  preparedFulfillment,
                  verifiedAt,
                );
              }
              if (
                this.standaloneRetirement !== undefined &&
                (await this.standaloneRetirement.holdLateStandalone(
                  transaction,
                  paymentId,
                  appliedAt,
                ))
              )
                return true;
              return this.fulfillment.executeInTransaction(
                transaction,
                checkoutId,
                paymentId,
                preparedFulfillment,
              );
            },
          }),
    });
    return true;
  }
}
