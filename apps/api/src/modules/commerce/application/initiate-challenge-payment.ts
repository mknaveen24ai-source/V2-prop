import type { PaymentProvider } from "@propfirm/providers";
import { PaymentProviderError } from "@propfirm/providers";
import type { Clock } from "@propfirm/shared/time";
import { commerceError } from "../domain/commerce-domain.js";
import { invoiceBindingMismatch, type PaymentPolicy } from "../domain/payment-policy.js";
import type {
  PaymentIdGenerator,
  PaymentIntentRecord,
  PaymentPersistencePort,
} from "./payment-ports.js";

export interface InitiateChallengePaymentInput {
  readonly userId: string;
  readonly publicCheckoutId: string;
  readonly idempotencyKey: string;
}

function response(payment: PaymentIntentRecord) {
  return Object.freeze({
    paymentId: payment.publicPaymentId,
    checkoutId: payment.publicCheckoutId,
    provider: payment.provider,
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
    private readonly policy: PaymentPolicy,
    private readonly clock: Clock,
    private readonly ids: PaymentIdGenerator,
  ) {}

  async execute(input: InitiateChallengePaymentInput) {
    const idempotencyKey = input.idempotencyKey.trim();
    if (idempotencyKey.length === 0 || idempotencyKey.length > 200) {
      throw commerceError("IDEMPOTENCY_KEY_REQUIRED", "A bounded idempotency key is required");
    }
    const reserved = await this.persistence.reservePaymentIntent({
      id: this.ids.generate(),
      publicPaymentId: this.ids.generate(),
      publicCheckoutId: input.publicCheckoutId,
      userId: input.userId,
      idempotencyKey: `${input.userId}:${idempotencyKey}`,
      createdAt: this.clock.now(),
    });
    if (reserved.payment.providerReference !== null || reserved.payment.provider !== "PLISIO") {
      return response(reserved.payment);
    }

    let invoice;
    if (reserved.created) {
      try {
        invoice = await this.provider.createInvoice({
          amount: reserved.payment.expectedUsdAmount,
          currency: this.policy.sourceCurrency,
          orderId: reserved.payment.publicPaymentId,
          publicCheckoutId: reserved.payment.publicCheckoutId,
          publicPaymentId: reserved.payment.publicPaymentId,
          orderName: `Prop Venturas challenge ${reserved.payment.publicCheckoutId}`,
          description: "Prop Venturas challenge purchase",
        });
      } catch (error: unknown) {
        if (!(error instanceof PaymentProviderError) || !error.ambiguousCreate) {
          await this.persistence.markCreateFailed(
            reserved.payment.id,
            error instanceof PaymentProviderError ? error.code : "PAYMENT_PROVIDER_FAILURE",
            this.clock.now(),
          );
          throw error;
        }
        await this.persistence.markCreateUnknown(reserved.payment.id, error.code, this.clock.now());
        invoice = await this.recover(reserved.payment);
      }
    } else {
      invoice = await this.recover(reserved.payment);
    }
    const mismatch = invoiceBindingMismatch(reserved.payment, invoice);
    if (mismatch !== null) {
      throw commerceError(
        "PAYMENT_PROVIDER_BINDING_MISMATCH",
        `Plisio invoice binding failed: ${mismatch}`,
      );
    }
    const boundAt = this.clock.now();
    return response(
      await this.persistence.bindPaymentInvoice({
        paymentId: reserved.payment.id,
        invoice,
        boundAt,
        nextReconciliationAt: new Date(
          boundAt.getTime() + this.policy.reconciliationStaleSeconds * 1_000,
        ),
      }),
    );
  }

  private async recover(payment: PaymentIntentRecord) {
    const match = await this.provider.findInvoiceByOrderNumber(payment.publicPaymentId);
    if (match === null) {
      throw new PaymentProviderError(
        "PAYMENT_PROVIDER_RETRYABLE",
        "Plisio invoice creation outcome remains ambiguous",
        true,
        true,
      );
    }
    const mismatch = invoiceBindingMismatch(payment, match);
    if (mismatch !== null) {
      throw commerceError(
        "PAYMENT_PROVIDER_BINDING_MISMATCH",
        `Plisio recovered invoice binding failed: ${mismatch}`,
      );
    }
    return match;
  }
}
