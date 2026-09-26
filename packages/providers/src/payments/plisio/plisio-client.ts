import {
  PaymentProviderError,
  type CreatePaymentInvoiceInput,
  type PaymentInvoice,
  type SupportedPaymentCurrency,
} from "../payment-provider.js";
import {
  plisioCreateResponseSchema,
  plisioCurrencyResponseSchema,
  plisioOperationListResponseSchema,
  plisioOperationResponseSchema,
  type PlisioOperationDto,
} from "./plisio-schemas.js";

export interface PlisioClientOptions {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly callbackUrl: string;
  readonly successUrl: string;
  readonly failureUrl: string;
  readonly expireMinutes: number;
  readonly allowedPsysCids?: readonly string[];
  readonly timeoutMilliseconds: number;
  readonly fetchImplementation?: typeof fetch;
}

function providerTimestamp(value: number | null): Date | null {
  if (value === null) return null;
  const milliseconds = value > 10_000_000_000 ? value : value * 1_000;
  const result = new Date(milliseconds);
  return Number.isNaN(result.valueOf()) ? null : result;
}

function operation(dto: PlisioOperationDto): PaymentInvoice {
  return Object.freeze({
    id: dto.txn_id ?? dto.id ?? "",
    orderId: dto.params?.order_number ?? null,
    amount: dto.source_amount ?? dto.params?.source_amount ?? null,
    currency: dto.source_currency ?? dto.params?.source_currency ?? null,
    status: dto.status,
    checkoutLink: dto.invoice_url,
    expiresAt: providerTimestamp(dto.expire_at_utc ?? dto.expire_utc),
    createdAt: providerTimestamp(dto.created_at_utc ?? dto.created_utc),
    cryptoAmount: dto.params?.amount ?? null,
    cryptoCurrency: dto.psys_cid ?? dto.params?.currency ?? dto.currency,
    receivedAmount: dto.received_amount ?? dto.actual_sum ?? dto.amount,
    confirmations: dto.confirmations,
    parentId: dto.parent_id,
    childIds: Object.freeze([...dto.child_ids]),
    switchId: dto.switch_id,
  });
}

function truthy(value: boolean | number | string | null | undefined): boolean {
  return value === true || value === 1 || value === "1" || value === "true";
}

export class PlisioClient {
  private readonly baseUrl: string;
  private readonly fetchImplementation: typeof fetch;

  constructor(private readonly options: PlisioClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.fetchImplementation = options.fetchImplementation ?? fetch;
  }

  async createInvoice(input: CreatePaymentInvoiceInput): Promise<PaymentInvoice> {
    const response = await this.request(
      "create invoice",
      "/invoices/new",
      {
        source_amount: input.amount,
        source_currency: input.currency,
        order_number: input.orderId,
        order_name: input.orderName,
        description: input.description,
        email: input.email,
        callback_url: appendJsonMode(this.options.callbackUrl),
        success_invoice_url: this.options.successUrl,
        fail_invoice_url: this.options.failureUrl,
        expire_min: String(this.options.expireMinutes),
        allowed_psys_cids: this.options.allowedPsysCids?.join(","),
        return_existing: "true",
      },
      true,
    );
    const body = await this.json(response, "create invoice");
    const parsed = plisioCreateResponseSchema.safeParse(body);
    if (!parsed.success || parsed.data.status === "error") {
      throw badResponse("Plisio create invoice response is invalid");
    }
    return Object.freeze({
      id: parsed.data.data.txn_id,
      orderId: input.orderId,
      amount: input.amount,
      currency: input.currency,
      status: "new",
      checkoutLink: parsed.data.data.invoice_url,
      expiresAt: providerTimestamp(parsed.data.data.expire_utc),
      createdAt: new Date(),
      cryptoAmount: parsed.data.data.invoice_total_sum,
      cryptoCurrency: parsed.data.data.psys_cid ?? null,
      receivedAmount: null,
      confirmations: null,
      parentId: null,
      childIds: Object.freeze([]),
      switchId: null,
    });
  }

  async getInvoice(transactionId: string): Promise<PaymentInvoice> {
    const response = await this.request(
      "get transaction",
      `/operations/${encodeURIComponent(transactionId)}`,
      {},
      false,
    );
    const body = await this.json(response, "get transaction");
    const parsed = plisioOperationResponseSchema.safeParse(body);
    if (!parsed.success || parsed.data.status === "error") {
      throw badResponse("Plisio transaction response is invalid");
    }
    const invoice = operation(parsed.data.data);
    if (invoice.id === "") throw badResponse("Plisio transaction response has no identifier");
    return invoice;
  }

  async findInvoiceByOrderNumber(orderId: string): Promise<PaymentInvoice | null> {
    const response = await this.request(
      "find transaction",
      "/operations",
      { search: orderId },
      false,
    );
    const body = await this.json(response, "find transaction");
    const parsed = plisioOperationListResponseSchema.safeParse(body);
    if (!parsed.success || parsed.data.status === "error") {
      throw badResponse("Plisio transaction search response is invalid");
    }
    const values = Array.isArray(parsed.data.data) ? parsed.data.data : parsed.data.data.operations;
    const match = values.find((item) => item.params?.order_number === orderId);
    return match === undefined ? null : operation(match);
  }

  async listSupportedCurrencies(
    fiatCurrency = "USD",
  ): Promise<readonly SupportedPaymentCurrency[]> {
    const response = await this.request(
      "list currencies",
      `/currencies/${encodeURIComponent(fiatCurrency)}`,
      {},
      false,
    );
    const body = await this.json(response, "list currencies");
    const parsed = plisioCurrencyResponseSchema.safeParse(body);
    if (!parsed.success || parsed.data.status === "error") {
      throw badResponse("Plisio currencies response is invalid");
    }
    return Object.freeze(
      parsed.data.data.map((item) =>
        Object.freeze({
          id: item.cid,
          name: item.name ?? item.cid,
          hidden: truthy(item.hidden),
          maintenance: truthy(item.maintenance),
          minimum: item.min_sum_in,
          precision: item.precision,
        }),
      ),
    );
  }

  private async request(
    operationName: string,
    path: string,
    parameters: Readonly<Record<string, string | undefined>>,
    ambiguousCreate: boolean,
  ): Promise<Response> {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(parameters)) {
      if (value !== undefined && value !== "") query.set(key, value);
    }
    query.set("api_key", this.options.apiKey);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.options.timeoutMilliseconds);
    try {
      const response = await this.fetchImplementation(
        `${this.baseUrl}${path}?${query.toString()}`,
        {
          headers: { Accept: "application/json" },
          signal: controller.signal,
        },
      );
      if (response.ok) return response;
      if (response.status === 401 || response.status === 403) {
        throw new PaymentProviderError(
          "PAYMENT_PROVIDER_AUTHENTICATION_FAILED",
          `Plisio ${operationName} authorization failed`,
          false,
        );
      }
      if (response.status === 404) {
        throw new PaymentProviderError(
          "PAYMENT_PROVIDER_NOT_FOUND",
          `Plisio ${operationName} resource was not found`,
          false,
        );
      }
      const retryable =
        response.status === 408 || response.status === 429 || response.status >= 500;
      throw new PaymentProviderError(
        retryable ? "PAYMENT_PROVIDER_RETRYABLE" : "PAYMENT_PROVIDER_BAD_RESPONSE",
        `Plisio ${operationName} failed with HTTP ${response.status}`,
        retryable,
        ambiguousCreate && retryable,
      );
    } catch (error: unknown) {
      if (error instanceof PaymentProviderError) throw error;
      if (error instanceof Error && error.name === "AbortError") {
        throw new PaymentProviderError(
          "PAYMENT_PROVIDER_TIMEOUT",
          `Plisio ${operationName} timed out`,
          true,
          ambiguousCreate,
        );
      }
      // Do not retain the fetch error: request URLs contain the API key.
      throw new PaymentProviderError(
        "PAYMENT_PROVIDER_RETRYABLE",
        `Plisio ${operationName} transport failed`,
        true,
        ambiguousCreate,
      );
    } finally {
      clearTimeout(timeout);
    }
  }

  private async json(response: Response, operationName: string): Promise<unknown> {
    try {
      return await response.json();
    } catch {
      throw badResponse(`Plisio ${operationName} response is not valid JSON`);
    }
  }
}

function appendJsonMode(url: string): string {
  const value = new URL(url);
  value.searchParams.set("json", "true");
  return value.toString();
}

function badResponse(message: string): PaymentProviderError {
  return new PaymentProviderError("PAYMENT_PROVIDER_BAD_RESPONSE", message, false);
}
