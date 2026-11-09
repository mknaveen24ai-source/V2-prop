import { createHash } from "node:crypto";
import {
  PaymentProviderError,
  type CreatePaymentInvoiceInput,
  type PaymentInvoice,
  type ProviderPaymentEvidence,
  type ProviderPaymentSummary,
} from "../payment-provider.js";
import {
  CRYPTO_INTEGER_DIGITS,
  CRYPTO_SCALE,
  USD_INTEGER_DIGITS,
  USD_SCALE,
  exactNumeric,
  parseLosslessJson,
  type LosslessValue,
} from "./lossless-json.js";
import {
  nowPaymentsAuthSchema,
  nowPaymentsCoinsSchema,
  nowPaymentsErrorSchema,
  nowPaymentsInvoiceSchema,
  nowPaymentsListSchema,
  nowPaymentsPaymentSchema,
} from "./nowpayments-schemas.js";

export const NOWPAYMENTS_PRODUCTION_BASE_URL = "https://api.nowpayments.io";
export const DEFAULT_MAX_RESPONSE_BYTES = 1_048_576;
const NOWPAYMENTS_CHECKOUT_HOST = "nowpayments.io";
const JWT_CACHE_MILLISECONDS = 240_000;
const LIST_PAGE_LIMIT = 500;
const LIST_MAX_PAGES = 20;
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const USD_AMOUNT_PATTERN = /^(?:0|[1-9]\d{0,15})(?:\.\d{1,8})?$/;

export interface NowPaymentsClientOptions {
  readonly baseUrl: string;
  readonly apiKey: string;
  /** Optional JWT credentials; without them `listPaymentsByInvoice` is unavailable. */
  readonly authEmail?: string | undefined;
  readonly authPassword?: string | undefined;
  readonly ipnCallbackUrl: string;
  readonly successUrl: string;
  readonly cancelUrl: string;
  readonly partiallyPaidUrl?: string | undefined;
  readonly isFixedRate: boolean;
  readonly isFeePaidByUser: boolean;
  /** One timeout covering the request and the complete body read. */
  readonly timeoutMilliseconds: number;
  readonly maxResponseBytes?: number | undefined;
  readonly fetchImplementation?: typeof fetch | undefined;
  /** Epoch milliseconds source (JWT cache); defaults to Date.now. */
  readonly now?: (() => number) | undefined;
}

interface Exchange {
  readonly status: number;
  readonly text: string;
}

interface CallOptions {
  readonly ambiguousCreate: boolean;
  readonly body?: string;
  readonly bearer?: string;
}

function ambiguousFailure(
  code: ConstructorParameters<typeof PaymentProviderError>[0],
  message: string,
  retryable: boolean,
): PaymentProviderError {
  return new PaymentProviderError(code, message, retryable, true);
}

function badResponse(message: string, ambiguous = false): PaymentProviderError {
  return new PaymentProviderError("PAYMENT_PROVIDER_BAD_RESPONSE", message, false, ambiguous);
}

function hashParts(parts: readonly (string | null)[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export class NowPaymentsClient {
  private readonly baseUrl: string;
  private readonly fetchImplementation: typeof fetch;
  private readonly maxResponseBytes: number;
  private readonly now: () => number;
  private token: { readonly value: string; readonly expiresAt: number } | null = null;
  private tokenFlight: Promise<string> | null = null;

  constructor(private readonly options: NowPaymentsClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.fetchImplementation = options.fetchImplementation ?? fetch;
    this.maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
    this.now = options.now ?? Date.now;
  }

  get hasListingCredentials(): boolean {
    return (
      this.options.authEmail !== undefined &&
      this.options.authEmail !== "" &&
      this.options.authPassword !== undefined &&
      this.options.authPassword !== ""
    );
  }

  async createInvoice(input: CreatePaymentInvoiceInput): Promise<PaymentInvoice> {
    if (!USD_AMOUNT_PATTERN.test(input.amount) || !/[1-9]/.test(input.amount)) {
      throw badResponse("Invoice amount is not a positive USD decimal with at most 8 digits");
    }
    if (input.currency !== "USD") throw badResponse("Invoice currency must be USD");
    if (input.orderId.length === 0 || input.orderId.length > 64) {
      throw badResponse("Invoice order identifier is invalid");
    }
    const shortId = input.orderId.replaceAll(/[^A-Za-z0-9_-]/g, "").slice(0, 12);
    // The price token is written verbatim from the exact USD string (never through a JS number).
    // pay_currency is not sent: the hosted page restriction is the merchant coin settings.
    const rest = JSON.stringify({
      price_currency: "usd",
      order_id: input.orderId,
      order_description: `Prop Venturas order ${shortId}`,
      ipn_callback_url: this.options.ipnCallbackUrl,
      success_url: this.options.successUrl,
      cancel_url: this.options.cancelUrl,
      partially_paid_url: this.options.partiallyPaidUrl ?? this.options.successUrl,
      is_fixed_rate: this.options.isFixedRate,
      is_fee_paid_by_user: this.options.isFeePaidByUser,
    });
    const body = `{"price_amount":${input.amount},${rest.slice(1)}`;
    const exchange = await this.exchange("create invoice", "POST", "/v1/invoice", {
      ambiguousCreate: true,
      body,
    });
    if (exchange.status !== 200 && exchange.status !== 201) {
      throw this.classifyFailure("create invoice", exchange, true);
    }
    const parsed = nowPaymentsInvoiceSchema.safeParse(this.parse(exchange.text, true));
    if (!parsed.success) {
      throw badResponse("NOWPayments create invoice response is invalid", true);
    }
    const invoice = parsed.data;
    let price: string;
    try {
      price = exactNumeric(invoice.price_amount, USD_SCALE, USD_INTEGER_DIGITS);
    } catch {
      throw badResponse("NOWPayments create invoice price is invalid", true);
    }
    if (
      invoice.order_id !== input.orderId ||
      invoice.price_currency.toLowerCase() !== "usd" ||
      price !== exactNumeric(input.amount, USD_SCALE, USD_INTEGER_DIGITS)
    ) {
      throw badResponse("NOWPayments create invoice response does not match the request", true);
    }
    let checkoutHost: URL;
    try {
      checkoutHost = new URL(invoice.invoice_url);
    } catch {
      throw badResponse("NOWPayments invoice URL is invalid", true);
    }
    // NP-FIX M2: the hosted checkout link must be https on NOWPayments' own host, never an
    // arbitrary origin. The invoice may already exist remotely, so this is an ambiguous create.
    const checkoutName = checkoutHost.hostname.toLowerCase();
    if (
      checkoutHost.protocol !== "https:" ||
      checkoutHost.username !== "" ||
      checkoutHost.password !== "" ||
      !(
        checkoutName === NOWPAYMENTS_CHECKOUT_HOST ||
        checkoutName.endsWith(`.${NOWPAYMENTS_CHECKOUT_HOST}`)
      )
    ) {
      throw badResponse("NOWPayments invoice URL is not an https NOWPayments host", true);
    }
    return Object.freeze({
      id: invoice.id,
      providerInvoiceId: invoice.id,
      orderId: invoice.order_id,
      amount: price,
      currency: "USD",
      status: "new",
      checkoutLink: invoice.invoice_url,
      expiresAt: input.checkoutDeadline,
      validUntil: null,
      validUntilSource: "LOCAL_CHECKOUT" as const,
      createdAt: invoice.created_at ?? new Date(this.now()),
      cryptoAmount: null,
      cryptoCurrency: null,
      receivedAmount: null,
      confirmations: null,
      parentId: null,
      childIds: Object.freeze([]),
      switchId: null,
    });
  }

  async getPaymentEvidence(providerPaymentId: string): Promise<ProviderPaymentEvidence> {
    if (!ID_PATTERN.test(providerPaymentId)) throw badResponse("Provider payment id is invalid");
    const exchange = await this.exchange(
      "get payment",
      "GET",
      `/v1/payment/${encodeURIComponent(providerPaymentId)}`,
      { ambiguousCreate: false },
    );
    if (exchange.status !== 200) throw this.classifyFailure("get payment", exchange, false);
    const parsed = nowPaymentsPaymentSchema.safeParse(this.parse(exchange.text, false));
    if (!parsed.success) throw badResponse("NOWPayments payment response is invalid");
    const payment = parsed.data;
    const usd = (token: string): string => exactNumeric(token, USD_SCALE, USD_INTEGER_DIGITS);
    const crypto = (token: string): string =>
      exactNumeric(token, CRYPTO_SCALE, CRYPTO_INTEGER_DIGITS);
    const nullable = (token: string | null, convert: (value: string) => string): string | null =>
      token === null ? null : convert(token);
    if (payment.payment_id !== providerPaymentId) {
      throw badResponse("NOWPayments payment response identity does not match the request");
    }
    const fields = {
      providerPaymentId: payment.payment_id,
      providerInvoiceId: payment.invoice_id,
      parentPaymentId: payment.parent_payment_id,
      originType: payment.origin_type,
      orderId: payment.order_id,
      status: payment.payment_status,
      priceAmount: usd(payment.price_amount),
      priceCurrency: payment.price_currency,
      payCurrency: payment.pay_currency,
      network: payment.network,
      payAmount: crypto(payment.pay_amount),
      actuallyPaid: crypto(payment.actually_paid),
      outcomeAmount: nullable(payment.outcome_amount, crypto),
      outcomeCurrency: payment.outcome_currency,
      actuallyPaidAtFiat: nullable(payment.actually_paid_at_fiat, usd),
      createdAt: payment.created_at,
      updatedAt: payment.updated_at,
      expirationEstimateDate: payment.expiration_estimate_date,
    };
    return Object.freeze({
      ...fields,
      evidenceHash: hashParts([
        fields.providerPaymentId,
        fields.providerInvoiceId,
        fields.parentPaymentId,
        fields.originType,
        fields.orderId,
        fields.status,
        fields.priceAmount,
        fields.priceCurrency,
        fields.payCurrency,
        fields.network,
        fields.payAmount,
        fields.actuallyPaid,
        fields.outcomeAmount,
        fields.outcomeCurrency,
        fields.actuallyPaidAtFiat,
        fields.createdAt?.toISOString() ?? null,
        fields.updatedAt?.toISOString() ?? null,
        fields.expirationEstimateDate?.toISOString() ?? null,
      ]),
    });
  }

  async listPaymentsByInvoice(
    providerInvoiceId: string,
  ): Promise<readonly ProviderPaymentSummary[]> {
    if (!this.hasListingCredentials) {
      throw new PaymentProviderError(
        "PAYMENT_PROVIDER_CAPABILITY_UNSUPPORTED",
        "NOWPayments payment listing credentials are not configured",
        false,
      );
    }
    if (!ID_PATTERN.test(providerInvoiceId)) throw badResponse("Provider invoice id is invalid");
    const result: ProviderPaymentSummary[] = [];
    for (let page = 0; page < LIST_MAX_PAGES; page += 1) {
      const query = new URLSearchParams({
        limit: String(LIST_PAGE_LIMIT),
        page: String(page),
        sortBy: "created_at",
        orderBy: "asc",
        // The published filter name differs between the specification and the collection.
        invoiceId: providerInvoiceId,
        invoiceid: providerInvoiceId,
      });
      const exchange = await this.exchange(
        "list payments",
        "GET",
        `/v1/payment/?${query.toString()}`,
        {
          ambiguousCreate: false,
          bearer: await this.bearer(),
        },
      );
      if (exchange.status !== 200) throw this.classifyFailure("list payments", exchange, false);
      const parsed = nowPaymentsListSchema.safeParse(this.parse(exchange.text, false));
      if (!parsed.success) throw badResponse("NOWPayments payment list response is invalid");
      for (const item of parsed.data.data) {
        // The filter is re-applied locally in case the provider ignores it.
        if (
          item.invoice_id !== providerInvoiceId &&
          !(item.invoice_id === null && item.parent_payment_id !== null)
        ) {
          continue;
        }
        result.push(
          Object.freeze({
            providerPaymentId: item.payment_id,
            providerInvoiceId: item.invoice_id,
            parentPaymentId: item.parent_payment_id,
            originType: item.origin_type,
            status: item.payment_status,
            priceAmount:
              item.price_amount === null
                ? null
                : exactNumeric(item.price_amount, USD_SCALE, USD_INTEGER_DIGITS),
            payAmount:
              item.pay_amount === null
                ? null
                : exactNumeric(item.pay_amount, CRYPTO_SCALE, CRYPTO_INTEGER_DIGITS),
            actuallyPaid:
              item.actually_paid === null
                ? null
                : exactNumeric(item.actually_paid, CRYPTO_SCALE, CRYPTO_INTEGER_DIGITS),
            outcomeAmount:
              item.outcome_amount === null
                ? null
                : exactNumeric(item.outcome_amount, CRYPTO_SCALE, CRYPTO_INTEGER_DIGITS),
          }),
        );
      }
      const pages = parsed.data.pagesCount === null ? null : Number(parsed.data.pagesCount);
      if (pages === null || !Number.isSafeInteger(pages)) {
        if (parsed.data.data.length < LIST_PAGE_LIMIT) return Object.freeze(result);
        continue;
      }
      if (page + 1 >= pages) return Object.freeze(result);
    }
    throw badResponse("NOWPayments payment list is incomplete");
  }

  async listMerchantCoins(): Promise<readonly string[]> {
    const exchange = await this.exchange("list merchant coins", "GET", "/v1/merchant/coins", {
      ambiguousCreate: false,
    });
    if (exchange.status !== 200) throw this.classifyFailure("list merchant coins", exchange, false);
    const parsed = nowPaymentsCoinsSchema.safeParse(this.parse(exchange.text, false));
    if (!parsed.success) throw badResponse("NOWPayments merchant coins response is invalid");
    // Case-normalized so the lower-case allowlist comparison cannot fail on provider casing (R1 L2).
    return Object.freeze(parsed.data.currencies.map((coin) => coin.trim().toLowerCase()));
  }

  private bearer(): Promise<string> {
    const cached = this.token;
    if (cached !== null && cached.expiresAt > this.now()) return Promise.resolve(cached.value);
    this.tokenFlight ??= this.authenticate().finally(() => {
      this.tokenFlight = null;
    });
    return this.tokenFlight;
  }

  private async authenticate(): Promise<string> {
    const exchange = await this.exchange("authenticate", "POST", "/v1/auth", {
      ambiguousCreate: false,
      body: JSON.stringify({
        email: this.options.authEmail,
        password: this.options.authPassword,
      }),
    });
    if (exchange.status !== 200 && exchange.status !== 201) {
      throw this.classifyFailure("authenticate", exchange, false);
    }
    const parsed = nowPaymentsAuthSchema.safeParse(this.parse(exchange.text, false));
    if (!parsed.success) throw badResponse("NOWPayments authentication response is invalid");
    this.token = {
      value: parsed.data.token,
      expiresAt: this.now() + JWT_CACHE_MILLISECONDS,
    };
    return parsed.data.token;
  }

  private parse(text: string, ambiguous: boolean): LosslessValue {
    try {
      return parseLosslessJson(text, { maxLength: this.maxResponseBytes });
    } catch {
      throw badResponse("NOWPayments response is not valid JSON", ambiguous);
    }
  }

  private classifyFailure(
    operation: string,
    exchange: Exchange,
    ambiguousCreate: boolean,
  ): PaymentProviderError {
    const { status } = exchange;
    const retryable = status === 408 || status === 429 || status >= 500;
    if (ambiguousCreate) {
      if (retryable) {
        return ambiguousFailure(
          "PAYMENT_PROVIDER_RETRYABLE",
          `NOWPayments ${operation} failed with HTTP ${status}`,
          true,
        );
      }
      const definiteStatuses = [400, 401, 403, 404, 422];
      if (definiteStatuses.includes(status) && this.hasErrorShape(exchange.text)) {
        if (status === 401 || status === 403) {
          return new PaymentProviderError(
            "PAYMENT_PROVIDER_AUTHENTICATION_FAILED",
            `NOWPayments ${operation} authorization failed`,
            false,
          );
        }
        if (status === 404) {
          return new PaymentProviderError(
            "PAYMENT_PROVIDER_NOT_FOUND",
            `NOWPayments ${operation} resource was not found`,
            false,
          );
        }
        return new PaymentProviderError(
          "PAYMENT_PROVIDER_BAD_RESPONSE",
          `NOWPayments ${operation} was rejected with HTTP ${status}`,
          false,
        );
      }
      // Unknown shape or status: the invoice might exist, so fail closed.
      return badResponse(`NOWPayments ${operation} returned an unrecognized HTTP ${status}`, true);
    }
    if (status === 401 || status === 403) {
      return new PaymentProviderError(
        "PAYMENT_PROVIDER_AUTHENTICATION_FAILED",
        `NOWPayments ${operation} authorization failed`,
        false,
      );
    }
    if (status === 404) {
      return new PaymentProviderError(
        "PAYMENT_PROVIDER_NOT_FOUND",
        `NOWPayments ${operation} resource was not found`,
        false,
      );
    }
    return new PaymentProviderError(
      retryable ? "PAYMENT_PROVIDER_RETRYABLE" : "PAYMENT_PROVIDER_BAD_RESPONSE",
      `NOWPayments ${operation} failed with HTTP ${status}`,
      retryable,
    );
  }

  private hasErrorShape(text: string): boolean {
    try {
      return nowPaymentsErrorSchema.safeParse(parseLosslessJson(text)).success;
    } catch {
      return false;
    }
  }

  /**
   * One AbortController covers connection, headers and the full size-capped body read, so a slow
   * body cannot outlive the timeout. Redirects are refused. Error bodies are never copied into
   * errors. The API key travels in a header only.
   */
  private async exchange(
    operation: string,
    method: "GET" | "POST",
    path: string,
    call: CallOptions,
  ): Promise<Exchange> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.options.timeoutMilliseconds);
    try {
      const headers: Record<string, string> = {
        Accept: "application/json",
        "x-api-key": this.options.apiKey,
      };
      if (call.body !== undefined) headers["Content-Type"] = "application/json";
      if (call.bearer !== undefined) headers["Authorization"] = `Bearer ${call.bearer}`;
      const init: RequestInit = {
        method,
        headers,
        redirect: "error",
        signal: controller.signal,
      };
      if (call.body !== undefined) init.body = call.body;
      const response = await this.fetchImplementation(`${this.baseUrl}${path}`, init);
      const text = await this.readBody(response, operation, call.ambiguousCreate);
      return { status: response.status, text };
    } catch (error: unknown) {
      if (error instanceof PaymentProviderError) throw error;
      if (controller.signal.aborted || (error instanceof Error && error.name === "AbortError")) {
        throw new PaymentProviderError(
          "PAYMENT_PROVIDER_TIMEOUT",
          `NOWPayments ${operation} timed out`,
          true,
          call.ambiguousCreate,
        );
      }
      // The underlying error is not retained so no request detail can leak.
      throw new PaymentProviderError(
        "PAYMENT_PROVIDER_RETRYABLE",
        `NOWPayments ${operation} transport failed`,
        true,
        call.ambiguousCreate,
      );
    } finally {
      clearTimeout(timeout);
    }
  }

  private async readBody(
    response: Response,
    operation: string,
    ambiguousCreate: boolean,
  ): Promise<string> {
    const tooLarge = (): PaymentProviderError =>
      new PaymentProviderError(
        "PAYMENT_PROVIDER_RESPONSE_TOO_LARGE",
        `NOWPayments ${operation} response is too large`,
        false,
        ambiguousCreate,
      );
    const declared = Number(response.headers.get("content-length") ?? "0");
    if (Number.isFinite(declared) && declared > this.maxResponseBytes) {
      await response.body?.cancel().catch(() => undefined);
      throw tooLarge();
    }
    if (response.body === null) return "";
    const reader = response.body.getReader() as {
      read(): Promise<{ done: boolean; value?: Uint8Array }>;
      cancel(): Promise<void>;
    };
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done || value === undefined) break;
      total += value.byteLength;
      if (total > this.maxResponseBytes) {
        await reader.cancel().catch(() => undefined);
        throw tooLarge();
      }
      chunks.push(value);
    }
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
    } catch {
      throw badResponse(`NOWPayments ${operation} response is not valid UTF-8`, ambiguousCreate);
    }
  }
}
