import type { PaymentPersistencePort } from "./payment-ports.js";
import { safeCheckoutLink } from "./safe-checkout-link.js";

export class GetChallengePaymentStatusUseCase {
  constructor(private readonly persistence: PaymentPersistencePort) {}

  async execute(userId: string, publicCheckoutId: string) {
    const payment = await this.persistence.getOwnPayment(userId, publicCheckoutId);
    return Object.freeze({
      paymentId: payment.publicPaymentId,
      checkoutId: payment.publicCheckoutId,
      provider: payment.provider,
      status: payment.status,
      asset: payment.asset,
      network: payment.network,
      providerStatus: payment.providerStatus,
      checkoutLink: safeCheckoutLink(payment.provider, payment.checkoutLink),
      expiresAt: payment.expiresAt?.toISOString() ?? null,
    });
  }
}
