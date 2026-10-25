import type { PaymentProvider } from "@propfirm/providers";
import { PaymentProviderError } from "@propfirm/providers";
import type { PaymentPersistencePort } from "../commerce/application/payment-ports.js";
import { invoiceBindingMismatch } from "../commerce/domain/payment-policy.js";
import type { WeeklyBillingService } from "./weekly-billing-service.js";

export class InitiateBillingPayment {
  constructor(
    private readonly billing: WeeklyBillingService,
    private readonly payments: PaymentPersistencePort,
    private readonly provider: PaymentProvider,
  ) {}
  async status(userId: string, publicPaymentId: string) {
    const payment = await this.payments.getPaymentByPublicId(publicPaymentId);
    if (payment.userId !== userId || !payment.billingObligationId)
      throw new Error("PAYMENT_NOT_FOUND");
    return Object.freeze({
      paymentId: payment.publicPaymentId,
      status: payment.status,
      obligationId: payment.billingObligationId,
      checkoutLink: payment.checkoutLink,
      amount: payment.expectedUsdAmount,
      expiresAt: payment.expiresAt?.toISOString() ?? null,
    });
  }
  async execute(input: { userId: string; obligationId: string; idempotencyKey: string }) {
    if (!input.idempotencyKey.trim() || input.idempotencyKey.length > 200)
      throw new Error("IDEMPOTENCY_KEY_REQUIRED");
    const reserved = await this.billing.reservePayment(input);
    let payment = await this.payments.getPaymentByPublicId(reserved.public_payment_id);
    if (payment.providerReference === null) {
      let invoice;
      if (reserved.created) {
        this.billing.calendar.assertPaymentWindow();
        try {
          invoice = await this.provider.createInvoice({
            amount: payment.expectedUsdAmount,
            currency: "USD",
            orderId: payment.publicPaymentId,
            publicCheckoutId: payment.publicCheckoutId,
            publicPaymentId: payment.publicPaymentId,
            orderName: `Prop Venturas weekly billing ${payment.publicPaymentId}`,
          });
        } catch (error: unknown) {
          if (!(error instanceof PaymentProviderError) || !error.ambiguousCreate) {
            await this.payments.markCreateFailed(
              payment.id,
              "PAYMENT_PROVIDER_FAILURE",
              this.billing.calendar.now(),
            );
            throw error;
          }
          await this.payments.markCreateUnknown(
            payment.id,
            error.code,
            this.billing.calendar.now(),
          );
          invoice = await this.provider.findInvoiceByOrderNumber(payment.publicPaymentId);
        }
      } else invoice = await this.provider.findInvoiceByOrderNumber(payment.publicPaymentId);
      if (!invoice) throw new Error("PAYMENT_PROVIDER_RETRYABLE");
      if (invoiceBindingMismatch(payment, invoice) !== null)
        throw new Error("PAYMENT_PROVIDER_BINDING_MISMATCH");
      const at = this.billing.calendar.now();
      payment = await this.payments.bindPaymentInvoice({
        paymentId: payment.id,
        invoice,
        boundAt: at,
        nextReconciliationAt: new Date(at.getTime() + 60_000),
      });
    }
    return Object.freeze({
      paymentId: payment.publicPaymentId,
      status: payment.status,
      amount: payment.expectedUsdAmount,
      currency: "USD",
      checkoutLink: payment.checkoutLink,
      expiresAt: payment.expiresAt?.toISOString() ?? null,
    });
  }
}
