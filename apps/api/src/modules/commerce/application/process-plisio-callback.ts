import { createHash } from "node:crypto";
import type { PaymentCallbackEvent, PaymentInvoice, PaymentProvider } from "@propfirm/providers";
import { PaymentProviderError } from "@propfirm/providers";
import type { Clock } from "@propfirm/shared/time";
import { commerceError } from "../domain/commerce-domain.js";
import type { PaymentPersistencePort } from "./payment-ports.js";
import type { PaymentSettlementService } from "./payment-settlement.js";

export class ProcessPlisioCallbackUseCase {
  constructor(
    private readonly persistence: PaymentPersistencePort,
    private readonly provider: PaymentProvider,
    private readonly settlement: PaymentSettlementService,
    private readonly clock: Clock,
    private readonly maximumBodyBytes: number,
  ) {}

  async execute(rawBody: Buffer): Promise<void> {
    if (rawBody.length > this.maximumBodyBytes) {
      throw commerceError("PAYMENT_CALLBACK_TOO_LARGE", "Plisio callback body is too large");
    }
    let event: PaymentCallbackEvent;
    try {
      event = this.provider.verifyCallback(rawBody);
    } catch (error: unknown) {
      if (error instanceof PaymentProviderError && error.code === "PAYMENT_CALLBACK_INVALID") {
        const fingerprint = createHash("sha256").update(rawBody).digest("hex");
        await this.persistence.recordInvalidCallback(fingerprint, this.clock.now());
      }
      throw error;
    }
    const receivedAt = this.clock.now();
    const delivery = await this.persistence.recordCallback({
      fingerprint: event.fingerprint,
      transactionId: event.transactionId,
      orderId: event.orderId,
      providerStatus: event.status,
      parentId: event.parentId,
      switchId: event.switchId,
      receivedAt,
    });
    if (delivery.processed) return;
    await this.settlement.apply({
      invoice: callbackInvoice(event, receivedAt),
      trigger: "CALLBACK",
      eventId: delivery.id,
    });
  }
}

function callbackInvoice(event: PaymentCallbackEvent, receivedAt: Date): PaymentInvoice {
  return Object.freeze({
    id: event.transactionId,
    orderId: event.orderId,
    amount: event.amount,
    currency: event.currency,
    status: event.status,
    checkoutLink: null,
    expiresAt: null,
    createdAt: receivedAt,
    cryptoAmount: event.cryptoAmount,
    cryptoCurrency: event.cryptoCurrency,
    receivedAmount: event.receivedAmount,
    confirmations: event.confirmations,
    parentId: event.parentId,
    childIds: event.childIds,
    switchId: event.switchId,
  });
}
