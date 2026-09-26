import type {
  CreatePaymentInvoiceInput,
  PaymentCallbackEvent,
  PaymentProvider,
} from "../payment-provider.js";
import { PlisioClient, type PlisioClientOptions } from "./plisio-client.js";
import { verifyPlisioCallback } from "./plisio-callback.js";

export class PlisioPaymentProvider implements PaymentProvider {
  private readonly client: PlisioClient;

  constructor(private readonly options: PlisioClientOptions) {
    this.client = new PlisioClient(options);
  }

  createInvoice(input: CreatePaymentInvoiceInput) {
    return this.client.createInvoice(input);
  }

  getInvoice(transactionId: string) {
    return this.client.getInvoice(transactionId);
  }

  findInvoiceByOrderNumber(orderId: string) {
    return this.client.findInvoiceByOrderNumber(orderId);
  }

  listSupportedCurrencies(fiatCurrency?: string) {
    return this.client.listSupportedCurrencies(fiatCurrency);
  }

  verifyCallback(rawBody: Buffer): PaymentCallbackEvent {
    return verifyPlisioCallback(rawBody, this.options.apiKey);
  }

  normalizeStatus(status: string): string {
    return status.trim().toLowerCase().replaceAll("_", " ");
  }
}
