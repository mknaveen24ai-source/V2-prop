import type {
  CreatePaymentInvoiceInput,
  PaymentProvider,
  PaymentWebhookEvent,
} from "../payment-provider.js";
import { BtcPayClient, type BtcPayClientOptions } from "./btcpay-client.js";
import { verifyBtcPayWebhook } from "./btcpay-webhook.js";

export interface BtcPayProviderOptions extends BtcPayClientOptions {
  readonly webhookSecret: string;
}

export class BtcPayPaymentProvider implements PaymentProvider {
  private readonly client: BtcPayClient;

  constructor(private readonly options: BtcPayProviderOptions) {
    this.client = new BtcPayClient(options);
  }

  createInvoice(input: CreatePaymentInvoiceInput) {
    return this.client.createInvoice(input);
  }

  getInvoice(invoiceId: string) {
    return this.client.getInvoice(invoiceId);
  }

  getInvoicePaymentMethods(invoiceId: string) {
    return this.client.getInvoicePaymentMethods(invoiceId);
  }

  findInvoicesByOrderId(orderId: string) {
    return this.client.findInvoicesByOrderId(orderId);
  }

  verifyWebhook(rawBody: Buffer, signature: string | undefined): PaymentWebhookEvent {
    return verifyBtcPayWebhook(rawBody, signature, this.options.webhookSecret);
  }
}
