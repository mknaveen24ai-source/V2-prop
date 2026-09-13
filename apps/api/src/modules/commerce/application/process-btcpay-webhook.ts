import { createHash } from "node:crypto";
import type { PaymentProvider } from "@propfirm/providers";
import type { Clock } from "@propfirm/shared/time";
import { commerceError } from "../domain/commerce-domain.js";
import {
  invoiceBindingMismatch,
  paymentMethodEvidence,
  settlementEvidenceMismatch,
  settlementAuthority,
  targetStatusForBtcPayEvent,
  type PaymentNetworkPolicy,
  type PaymentTargetStatus,
} from "../domain/payment-policy.js";
import type { FulfillPaidChallengeOrderUseCase } from "./fulfill-paid-challenge-order.js";
import type { PaymentPersistencePort } from "./payment-ports.js";

export class ProcessBtcPayWebhookUseCase {
  constructor(
    private readonly persistence: PaymentPersistencePort,
    private readonly provider: PaymentProvider,
    private readonly fulfillment: FulfillPaidChallengeOrderUseCase,
    private readonly policy: PaymentNetworkPolicy,
    private readonly clock: Clock,
  ) {}

  async execute(rawBody: Buffer, signature: string | undefined): Promise<void> {
    if (rawBody.length > 65_536) {
      throw commerceError("PAYMENT_WEBHOOK_TOO_LARGE", "BTCPay webhook body is too large");
    }
    const event = this.provider.verifyWebhook(rawBody, signature);
    if (event.storeId !== this.policy.expectedStoreId) {
      throw commerceError("PAYMENT_WEBHOOK_WRONG_STORE", "BTCPay webhook store is invalid");
    }
    const targetStatus = targetStatusForBtcPayEvent(event.type);
    const receivedAt = this.clock.now();
    const delivery = await this.persistence.recordDelivery({
      deliveryId: event.deliveryId,
      payloadHash: createHash("sha256").update(rawBody).digest("hex"),
      normalizedStatus: targetStatus,
      eventType: event.type,
      originalDeliveryId: event.originalDeliveryId,
      isRedelivery: event.isRedelivery,
      invoiceId: event.invoiceId,
      manuallyMarked: event.manuallyMarked ?? null,
      overPaid: event.overPaid ?? null,
      receivedAt,
    });
    if (delivery.processed) return;

    let invoice;
    try {
      invoice = await this.provider.getInvoice(event.invoiceId);
    } catch (error: unknown) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "PAYMENT_PROVIDER_NOT_FOUND"
      ) {
        await this.persistence.markUnknownDeliveryProcessed(delivery.id, this.clock.now());
        return;
      }
      throw error;
    }
    const payment = await this.persistence.findPaymentForInvoice(invoice.id, invoice.orderId);
    if (payment === null) {
      await this.persistence.markUnknownDeliveryProcessed(delivery.id, this.clock.now());
      return;
    }

    const bindingMismatch = invoiceBindingMismatch(payment, invoice, this.policy.expectedStoreId);
    let effectiveTarget: PaymentTargetStatus =
      bindingMismatch === null ? targetStatus : "MISMATCH_REVIEW";
    let mismatchReason = bindingMismatch;
    let expectedAssetQuantity: string | null = null;
    let receivedAssetQuantity: string | null = null;
    let providerPaymentMethodId: string | null = null;

    let authoritativeLateSettlement = false;
    if (event.type === "InvoiceSettled" && bindingMismatch === null) {
      const methods = await this.provider.getInvoicePaymentMethods(invoice.id);
      if (payment.status === "EXPIRED") {
        effectiveTarget = "EXPIRED";
        mismatchReason = null;
        if (invoice.status === "Settled") {
          try {
            const evidence = paymentMethodEvidence(methods, this.policy, {
              requireReceivedFunds: true,
              preferredPaymentMethodId: payment.providerPaymentMethodId,
            });
            effectiveTarget = "MISMATCH_REVIEW";
            mismatchReason = "LATE_PAYMENT";
            expectedAssetQuantity = evidence.expectedAssetQuantity;
            receivedAssetQuantity = evidence.receivedAssetQuantity;
            providerPaymentMethodId = evidence.paymentMethodId;
            authoritativeLateSettlement = true;
          } catch {
            // An expired payment remains terminal unless current evidence proves actual funds.
          }
        }
      } else {
        const authority = settlementAuthority(invoice, methods, payment.providerPaymentMethodId);
        const evidenceMismatch = settlementEvidenceMismatch(event);
        effectiveTarget = evidenceMismatch === null ? authority.targetStatus : "MISMATCH_REVIEW";
        mismatchReason = evidenceMismatch ?? authority.reason;
        expectedAssetQuantity = authority.expectedAssetQuantity;
        receivedAssetQuantity = authority.receivedAssetQuantity;
        providerPaymentMethodId = authority.paymentMethodId;
      }
    }

    const applied = await this.persistence.applyPaymentEvent({
      eventId: delivery.id,
      paymentId: payment.id,
      invoice,
      targetStatus: effectiveTarget,
      providerPaymentMethodId,
      expectedAssetQuantity,
      receivedAssetQuantity,
      mismatchReason,
      manuallyMarked: event.manuallyMarked,
      overPaid: event.overPaid,
      authoritativeLateSettlement,
      appliedAt: this.clock.now(),
    });
    if (applied.alreadyProcessed) return;
    if (applied.shouldFulfill) {
      await this.fulfillment.execute(applied.checkoutId, applied.paymentId);
      await this.persistence.markDeliveryProcessed(delivery.id, this.clock.now());
    }
  }
}
