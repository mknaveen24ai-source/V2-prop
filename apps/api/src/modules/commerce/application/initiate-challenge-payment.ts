import type { PaymentProvider } from "@propfirm/providers";
import type { Clock } from "@propfirm/shared/time";
import { commerceError } from "../domain/commerce-domain.js";
import type { PaymentPolicy } from "../domain/payment-policy.js";
import type {
  PaymentIdGenerator,
  PaymentIntentRecord,
  PaymentPersistencePort,
} from "./payment-ports.js";
import { safeCheckoutLink } from "./safe-checkout-link.js";
import { HOSTED_PAYMENT_NETWORK, PaymentIntentCreator } from "./payment-intent-creator.js";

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
    checkoutLink: safeCheckoutLink(payment.provider, payment.checkoutLink),
    expiresAt: payment.expiresAt?.toISOString() ?? null,
  });
}

export class InitiateChallengePaymentUseCase {
  private readonly creator: PaymentIntentCreator;

  constructor(
    private readonly persistence: PaymentPersistencePort,
    provider: PaymentProvider,
    private readonly policy: PaymentPolicy,
    private readonly clock: Clock,
    private readonly ids: PaymentIdGenerator,
  ) {
    this.creator = new PaymentIntentCreator(persistence, provider, policy, clock);
  }

  async execute(input: InitiateChallengePaymentInput) {
    const idempotencyKey = input.idempotencyKey.trim();
    if (idempotencyKey.length === 0 || idempotencyKey.length > 200) {
      throw commerceError("IDEMPOTENCY_KEY_REQUIRED", "A bounded idempotency key is required");
    }
    // Refused before any row exists (NP-B3): a disabled creator leaves no intent behind.
    await this.creator.assertCreationAllowed();
    const reserved = await this.persistence.reservePaymentIntent({
      id: this.ids.generate(),
      publicPaymentId: this.ids.generate(),
      publicCheckoutId: input.publicCheckoutId,
      userId: input.userId,
      idempotencyKey: `${input.userId}:${idempotencyKey}`,
      createdAt: this.clock.now(),
      provider: this.policy.providerId,
      network: HOSTED_PAYMENT_NETWORK,
    });
    const payment = await this.creator.create(reserved.payment, {
      orderName: `Prop Venturas challenge ${reserved.payment.publicCheckoutId}`,
      description: "Prop Venturas challenge purchase",
    });
    return response(payment);
  }
}
