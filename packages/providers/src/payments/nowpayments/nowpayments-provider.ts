import {
  PaymentProviderError,
  type CreatePaymentInvoiceInput,
  type PaymentCallbackEvent,
  type PaymentInvoice,
  type PaymentProvider,
  type PaymentProviderCapabilities,
  type ProviderPaymentEvidence,
  type ProviderPaymentSummary,
  type SupportedPaymentCurrency,
} from "../payment-provider.js";
import { NowPaymentsClient, type NowPaymentsClientOptions } from "./nowpayments-client.js";
import { verifyNowPaymentsIpn, type NowPaymentsIpnSignatureProfile } from "./nowpayments-ipn.js";

const COINS_CACHE_MILLISECONDS = 300_000;

export interface NowPaymentsProviderOptions extends NowPaymentsClientOptions {
  readonly ipnSecret: string;
  /** Optional pin; unset verifies every known canonicalization profile. */
  readonly ipnSignatureProfile?: NowPaymentsIpnSignatureProfile | undefined;
  readonly ipnMaxBodyBytes?: number | undefined;
  /** New-invoice gate only. Retrieval and callback verification never depend on it. */
  readonly createEnabled: boolean;
}

function unsupported(message: string): PaymentProviderError {
  return new PaymentProviderError("PAYMENT_PROVIDER_CAPABILITY_UNSUPPORTED", message, false);
}

export class NowPaymentsPaymentProvider implements PaymentProvider {
  readonly id = "NOWPAYMENTS" as const;
  readonly capabilities: PaymentProviderCapabilities;
  private readonly client: NowPaymentsClient;
  private readonly now: () => number;
  private coins: { readonly values: readonly string[]; readonly expiresAt: number } | null = null;
  private coinsFlight: Promise<readonly string[]> | null = null;

  constructor(private readonly options: NowPaymentsProviderOptions) {
    this.client = new NowPaymentsClient(options);
    this.now = options.now ?? Date.now;
    this.capabilities = Object.freeze({
      getInvoice: false,
      findInvoiceByOrderNumber: false,
      listPaymentsByInvoice: this.client.hasListingCredentials,
      listMerchantCoins: true,
    });
  }

  async createInvoice(input: CreatePaymentInvoiceInput): Promise<PaymentInvoice> {
    if (!this.options.createEnabled) {
      throw new PaymentProviderError(
        "PAYMENT_CREATION_DISABLED",
        "NOWPayments invoice creation is disabled",
        false,
      );
    }
    if (input.payCurrencies.length === 0) {
      throw new PaymentProviderError(
        "PAYMENT_CREATION_DISABLED",
        "NOWPayments accepted coin allowlist is empty",
        false,
      );
    }
    // Preflight: the hosted page offers the merchant's enabled coins, so they must all be allowed.
    const enabled = await this.merchantCoins();
    const allowed = new Set(input.payCurrencies);
    if (enabled.length === 0 || enabled.some((coin) => !allowed.has(coin))) {
      throw new PaymentProviderError(
        "PAYMENT_PROVIDER_MERCHANT_COINS_MISMATCH",
        "NOWPayments merchant coin settings do not match the accepted coin allowlist",
        false,
      );
    }
    return this.client.createInvoice(input);
  }

  getInvoice(): Promise<PaymentInvoice> {
    return Promise.reject(unsupported("NOWPayments has no verified invoice retrieval"));
  }

  findInvoiceByOrderNumber(): Promise<PaymentInvoice | null> {
    // No verified lookup by order_id exists. Never used to justify creating a second invoice.
    return Promise.resolve(null);
  }

  async listSupportedCurrencies(): Promise<readonly SupportedPaymentCurrency[]> {
    const coins = await this.merchantCoins();
    return Object.freeze(
      coins.map((code) =>
        Object.freeze({
          id: code,
          name: code,
          hidden: false,
          maintenance: false,
          minimum: null,
          precision: null,
        }),
      ),
    );
  }

  verifyCallback(
    rawBody: Buffer,
    signatureHeader?: string | readonly string[],
  ): PaymentCallbackEvent {
    return verifyNowPaymentsIpn(rawBody, signatureHeader, {
      secret: this.options.ipnSecret,
      signatureProfile: this.options.ipnSignatureProfile,
      maxBodyBytes: this.options.ipnMaxBodyBytes,
    });
  }

  normalizeStatus(status: string): string {
    return status.trim().toLowerCase().replaceAll("_", " ");
  }

  getPaymentEvidence(providerPaymentId: string): Promise<ProviderPaymentEvidence> {
    return this.client.getPaymentEvidence(providerPaymentId);
  }

  listPaymentsByInvoice(providerInvoiceId: string): Promise<readonly ProviderPaymentSummary[]> {
    return this.client.listPaymentsByInvoice(providerInvoiceId);
  }

  listMerchantCoins(): Promise<readonly string[]> {
    return this.client.listMerchantCoins();
  }

  private merchantCoins(): Promise<readonly string[]> {
    const cached = this.coins;
    if (cached !== null && cached.expiresAt > this.now()) return Promise.resolve(cached.values);
    this.coinsFlight ??= this.client
      .listMerchantCoins()
      .then((values) => {
        this.coins = { values, expiresAt: this.now() + COINS_CACHE_MILLISECONDS };
        return values;
      })
      .finally(() => {
        this.coinsFlight = null;
      });
    return this.coinsFlight;
  }
}
