import type { PaymentAsset, PaymentNetwork, PaymentProvider } from "@propfirm/providers";
import { PaymentProviderError } from "@propfirm/providers";
import type { Clock } from "@propfirm/shared/time";
import { commerceError } from "../domain/commerce-domain.js";
import {
  invoiceBindingMismatch,
  providerPaymentMethodFor,
  type PaymentNetworkPolicy,
} from "../domain/payment-policy.js";
import type {
  PaymentIdGenerator,
  PaymentIntentRecord,
  PaymentPersistencePort,
} from "./payment-ports.js";

export interface InitiateChallengePaymentInput {
  readonly userId: string;
  readonly publicCheckoutId: string;
  readonly idempotencyKey: string;
  readonly asset: PaymentAsset;
  readonly network: PaymentNetwork;
}

function response(payment: PaymentIntentRecord) {
  return Object.freeze({
    paymentId: payment.publicPaymentId,
    checkoutId: payment.publicCheckoutId,
    status: payment.status,
    asset: payment.asset,
    network: payment.network,
    checkoutLink: payment.checkoutLink,
    expiresAt: payment.expiresAt?.toISOString() ?? null,
  });
}

export class InitiateChallengePaymentUseCase {
  constructor(
    private readonly persistence: PaymentPersistencePort,
    private readonly provider: PaymentProvider,
    private readonly policy: PaymentNetworkPolicy,
    private readonly clock: Clock,
    private readonly ids: PaymentIdGenerator,
  ) {}

  async execute(input: InitiateChallengePaymentInput) {
    const idempotencyKey = input.idempotencyKey.trim();
    if (idempotencyKey.length === 0 || idempotencyKey.length > 200) {
      throw commerceError("IDEMPOTENCY_KEY_REQUIRED", "A bounded idempotency key is required");
    }
    const providerPaymentMethodId = providerPaymentMethodFor(
      this.policy,
      input.asset,
      input.network,
    );
    const reserved = await this.persistence.reservePaymentIntent({
      id: this.ids.generate(),
      publicPaymentId: this.ids.generate(),
      publicCheckoutId: input.publicCheckoutId,
      userId: input.userId,
      idempotencyKey: `${input.userId}:${idempotencyKey}`,
      asset: input.asset,
      network: input.network,
      providerPaymentMethodId,
      createdAt: this.clock.now(),
    });
    if (reserved.payment.providerReference !== null) return response(reserved.payment);

    let invoice;
    if (reserved.created) {
      try {
        invoice = await this.provider.createInvoice({
          amount: reserved.payment.expectedUsdAmount,
          currency: "USD",
          orderId: reserved.payment.publicPaymentId,
          publicCheckoutId: reserved.payment.publicCheckoutId,
          publicPaymentId: reserved.payment.publicPaymentId,
          asset: reserved.payment.asset,
          network: reserved.payment.network,
          providerPaymentMethodId,
        });
      } catch (error: unknown) {
        if (!(error instanceof PaymentProviderError) || !error.ambiguousCreate) throw error;
        invoice = await this.recover(reserved.payment);
      }
    } else {
      invoice = await this.recover(reserved.payment);
    }
    const mismatch = invoiceBindingMismatch(reserved.payment, invoice, this.policy.expectedStoreId);
    if (mismatch !== null) {
      throw commerceError("PAYMENT_PROVIDER_BINDING_MISMATCH", "BTCPay invoice binding failed");
    }
    return response(
      await this.persistence.bindPaymentInvoice({
        paymentId: reserved.payment.id,
        invoice,
        providerPaymentMethodId,
        boundAt: this.clock.now(),
      }),
    );
  }

  private async recover(payment: PaymentIntentRecord) {
    const matches = await this.provider.findInvoicesByOrderId(payment.publicPaymentId);
    if (matches.length === 0) {
      throw new PaymentProviderError(
        "PAYMENT_PROVIDER_RETRYABLE",
        "BTCPay invoice creation outcome remains ambiguous",
        true,
        true,
      );
    }
    if (matches.length !== 1) {
      throw commerceError(
        "PAYMENT_PROVIDER_BINDING_MISMATCH",
        "BTCPay order correlation is not unique",
      );
    }
    const match = matches[0];
    if (match === undefined) {
      throw commerceError("PAYMENT_PROVIDER_BINDING_MISMATCH", "BTCPay invoice is missing");
    }
    const mismatch = invoiceBindingMismatch(payment, match, this.policy.expectedStoreId);
    if (mismatch !== null) {
      throw commerceError("PAYMENT_PROVIDER_BINDING_MISMATCH", "BTCPay invoice binding failed");
    }
    return match;
  }
}
