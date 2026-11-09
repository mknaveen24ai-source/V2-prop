import type { PaymentProvider } from "@propfirm/providers";
import {
  HOSTED_PAYMENT_NETWORK,
  PaymentIntentCreator,
} from "../commerce/application/payment-intent-creator.js";
import type { PaymentPersistencePort } from "../commerce/application/payment-ports.js";
import { safeCheckoutLink } from "../commerce/application/safe-checkout-link.js";
import type { PaymentPolicy } from "../commerce/domain/payment-policy.js";
import type { BillingPort } from "./billing-port.js";

export class InitiateBillingPayment {
  private readonly creator: PaymentIntentCreator;

  constructor(
    private readonly billing: BillingPort,
    private readonly payments: PaymentPersistencePort,
    provider: PaymentProvider,
    private readonly policy: PaymentPolicy,
  ) {
    this.creator = new PaymentIntentCreator(payments, provider, policy, {
      now: () => billing.now(),
    });
  }
  async status(userId: string, publicPaymentId: string) {
    const payment = await this.payments.getPaymentByPublicId(publicPaymentId);
    if (payment.userId !== userId || !payment.billingObligationId)
      throw new Error("PAYMENT_NOT_FOUND");
    return Object.freeze({
      paymentId: payment.publicPaymentId,
      status: payment.status,
      obligationId: payment.billingObligationId,
      checkoutLink: safeCheckoutLink(payment.provider, payment.checkoutLink),
      amount: payment.expectedUsdAmount,
      expiresAt: payment.expiresAt?.toISOString() ?? null,
    });
  }
  async execute(input: { userId: string; obligationId: string; idempotencyKey: string }) {
    if (!input.idempotencyKey.trim() || input.idempotencyKey.length > 200)
      throw new Error("IDEMPOTENCY_KEY_REQUIRED");
    // Refused before any row exists: a disabled creator leaves no payment behind (NP-B3).
    await this.creator.assertCreationAllowed();
    const reserved = await this.billing.reservePayment({
      ...input,
      provider: this.policy.providerId,
      network: HOSTED_PAYMENT_NETWORK,
    });
    let payment = await this.payments.getPaymentByPublicId(reserved.public_payment_id);
    if (payment.providerReference === null) {
      if (reserved.created) this.billing.assertInvoiceCreatable(reserved);
      payment = await this.creator.create(payment, {
        orderName: `Prop Venturas weekly billing ${payment.publicPaymentId}`,
      });
    }
    return Object.freeze({
      paymentId: payment.publicPaymentId,
      status: payment.status,
      amount: payment.expectedUsdAmount,
      currency: "USD",
      checkoutLink: safeCheckoutLink(payment.provider, payment.checkoutLink),
      expiresAt: payment.expiresAt?.toISOString() ?? null,
    });
  }
}
