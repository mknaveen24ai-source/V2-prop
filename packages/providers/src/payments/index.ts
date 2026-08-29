import type { MonetaryAmount } from "@propfirm/shared";

export interface CreatePaymentSessionParams {
  readonly orderId: string;
  readonly amount: MonetaryAmount;
  readonly customerEmail: string;
  readonly successUrl: string;
  readonly cancelUrl: string;
}

export interface PaymentSessionResult {
  readonly sessionId: string;
  readonly checkoutUrl: string;
}

export interface IPaymentProvider {
  readonly providerName: string;
  createCheckoutSession(
    params: CreatePaymentSessionParams,
  ): Promise<PaymentSessionResult>;
  verifyWebhookSignature(rawBody: string, signature: string): boolean;
}
