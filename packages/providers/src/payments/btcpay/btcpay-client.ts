import {
  PaymentProviderError,
  type CreatePaymentInvoiceInput,
  type InvoicePaymentMethod,
  type PaymentInvoice,
} from "../payment-provider.js";
import {
  btcPayInvoiceListSchema,
  btcPayInvoiceSchema,
  btcPayPaymentMethodsSchema,
  type BtcPayInvoiceDto,
} from "./btcpay-schemas.js";

export interface BtcPayClientOptions {
  readonly baseUrl: string;
  readonly storeId: string;
  readonly apiKey: string;
  readonly timeoutMilliseconds: number;
  readonly fetchImplementation?: typeof fetch;
}

function invoice(dto: BtcPayInvoiceDto): PaymentInvoice {
  const expiration = dto.expirationTime;
  return Object.freeze({
    id: dto.id,
    storeId: dto.storeId,
    orderId: dto.metadata.orderId,
    amount: dto.amount,
    currency: dto.currency,
    status: dto.status,
    additionalStatus: dto.additionalStatus ?? null,
    checkoutLink: dto.checkoutLink ?? null,
    expiresAt:
      expiration === undefined || expiration === null ? null : new Date(expiration * 1_000),
    manuallyMarked: dto.manuallyMarked ?? false,
  });
}

function providerError(error: unknown, operation: string, ambiguousCreate: boolean): never {
  if (error instanceof PaymentProviderError) throw error;
  if (error instanceof Error && error.name === "AbortError") {
    throw new PaymentProviderError(
      "PAYMENT_PROVIDER_TIMEOUT",
      `BTCPay ${operation} timed out`,
      true,
      ambiguousCreate,
      { cause: error },
    );
  }
  throw new PaymentProviderError(
    "PAYMENT_PROVIDER_RETRYABLE",
    `BTCPay ${operation} transport failed`,
    true,
    ambiguousCreate,
    { cause: error },
  );
}

export class BtcPayClient {
  private readonly baseUrl: string;
  private readonly fetchImplementation: typeof fetch;

  constructor(private readonly options: BtcPayClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.fetchImplementation = options.fetchImplementation ?? fetch;
  }

  async createInvoice(input: CreatePaymentInvoiceInput): Promise<PaymentInvoice> {
    const response = await this.request(
      "create invoice",
      `/api/v1/stores/${encodeURIComponent(this.options.storeId)}/invoices`,
      {
        method: "POST",
        body: JSON.stringify({
          amount: input.amount,
          currency: input.currency,
          metadata: {
            orderId: input.orderId,
            checkoutId: input.publicCheckoutId,
            paymentId: input.publicPaymentId,
          },
          checkout: {
            paymentMethods: [input.providerPaymentMethodId],
            defaultPaymentMethod: input.providerPaymentMethodId,
          },
        }),
      },
      true,
    );
    return this.parseInvoice(response);
  }

  async getInvoice(invoiceId: string): Promise<PaymentInvoice> {
    const response = await this.request(
      "get invoice",
      `/api/v1/stores/${encodeURIComponent(this.options.storeId)}/invoices/${encodeURIComponent(invoiceId)}`,
      { method: "GET" },
      false,
    );
    return this.parseInvoice(response);
  }

  async findInvoicesByOrderId(orderId: string): Promise<readonly PaymentInvoice[]> {
    const query = new URLSearchParams({ orderId });
    const response = await this.request(
      "find invoices",
      `/api/v1/stores/${encodeURIComponent(this.options.storeId)}/invoices?${query.toString()}`,
      { method: "GET" },
      false,
    );
    const body = await this.json(response, "find invoices");
    const parsed = btcPayInvoiceListSchema.safeParse(body);
    if (!parsed.success) {
      throw new PaymentProviderError(
        "PAYMENT_PROVIDER_BAD_RESPONSE",
        "BTCPay find invoices response is invalid",
        false,
        false,
        { cause: parsed.error },
      );
    }
    return Object.freeze(parsed.data.map(invoice));
  }

  async getInvoicePaymentMethods(invoiceId: string): Promise<readonly InvoicePaymentMethod[]> {
    const response = await this.request(
      "get invoice payment methods",
      `/api/v1/stores/${encodeURIComponent(this.options.storeId)}/invoices/${encodeURIComponent(invoiceId)}/payment-methods`,
      { method: "GET" },
      false,
    );
    const body = await this.json(response, "get invoice payment methods");
    const parsed = btcPayPaymentMethodsSchema.safeParse(body);
    if (!parsed.success) {
      throw new PaymentProviderError(
        "PAYMENT_PROVIDER_BAD_RESPONSE",
        "BTCPay payment methods response is invalid",
        false,
        false,
        { cause: parsed.error },
      );
    }
    return Object.freeze(
      parsed.data.map((method) =>
        Object.freeze({
          paymentMethodId: method.paymentMethodId ?? method.paymentMethod ?? "",
          due: method.due ?? null,
          paid: method.paymentMethodPaid ?? method.paid ?? null,
        }),
      ),
    );
  }

  private async request(
    operation: string,
    path: string,
    init: Pick<RequestInit, "method" | "body">,
    ambiguousCreate: boolean,
  ): Promise<Response> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.options.timeoutMilliseconds);
    try {
      const response = await this.fetchImplementation(`${this.baseUrl}${path}`, {
        ...init,
        headers: {
          Accept: "application/json",
          Authorization: `token ${this.options.apiKey}`,
          ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        signal: controller.signal,
      });
      if (response.ok) return response;
      if (response.status === 401 || response.status === 403) {
        throw new PaymentProviderError(
          "PAYMENT_PROVIDER_AUTHENTICATION_FAILED",
          `BTCPay ${operation} authorization failed`,
          false,
        );
      }
      if (response.status === 404) {
        throw new PaymentProviderError(
          "PAYMENT_PROVIDER_NOT_FOUND",
          `BTCPay ${operation} resource was not found`,
          false,
        );
      }
      const retryable =
        response.status === 408 || response.status === 429 || response.status >= 500;
      throw new PaymentProviderError(
        retryable ? "PAYMENT_PROVIDER_RETRYABLE" : "PAYMENT_PROVIDER_BAD_RESPONSE",
        `BTCPay ${operation} failed with HTTP ${response.status}`,
        retryable,
        ambiguousCreate && retryable,
      );
    } catch (error: unknown) {
      providerError(error, operation, ambiguousCreate);
    } finally {
      clearTimeout(timeout);
    }
  }

  private async parseInvoice(response: Response): Promise<PaymentInvoice> {
    const body = await this.json(response, "invoice");
    const parsed = btcPayInvoiceSchema.safeParse(body);
    if (!parsed.success) {
      throw new PaymentProviderError(
        "PAYMENT_PROVIDER_BAD_RESPONSE",
        "BTCPay invoice response is invalid",
        false,
        false,
        { cause: parsed.error },
      );
    }
    return invoice(parsed.data);
  }

  private async json(response: Response, operation: string): Promise<unknown> {
    try {
      return await response.json();
    } catch (error: unknown) {
      throw new PaymentProviderError(
        "PAYMENT_PROVIDER_BAD_RESPONSE",
        `BTCPay ${operation} response is not valid JSON`,
        false,
        false,
        { cause: error },
      );
    }
  }
}
