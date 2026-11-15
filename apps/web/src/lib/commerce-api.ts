import { ApiClientError, createPublicApiClient, type ApiClient } from "./api-client";

const DECIMAL_STRING_PATTERN = /^(?:0|[1-9]\d*)(?:\.\d+)?$/;

export type PaymentAsset = "CRYPTO" | "BTC" | "USDT";
export type PaymentNetwork =
  | "NOWPAYMENTS_HOSTED"
  | "PLISIO_HOSTED"
  | "BITCOIN_MAINNET"
  | "TRON_TRC20"
  | "POLYGON_POS"
  | "BSC_BEP20";
/** `PLISIO` and `BTCPAY_SERVER` stay readable for historical payments; new payments use the others. */
export type PaymentProvider = "NOWPAYMENTS" | "MOCK" | "PLISIO" | "BTCPAY_SERVER";
const PAYMENT_PROVIDERS: readonly PaymentProvider[] = [
  "NOWPAYMENTS",
  "MOCK",
  "PLISIO",
  "BTCPAY_SERVER",
];
export type PaymentStatusValue =
  | "CREATED"
  | "CREATE_UNKNOWN"
  | "AWAITING_PAYMENT"
  | "DETECTED"
  | "CONFIRMING"
  | "CONFIRMED"
  | "MISMATCH_REVIEW"
  | "MANUAL_REVIEW"
  | "EXPIRED"
  | "FAILED"
  | "REFUNDED";

export interface CouponValidation {
  readonly valid: true;
  readonly code: string;
  readonly baseAmount: string;
  readonly discountAmount: string;
  readonly finalAmount: string;
}

export interface AffiliateValidation {
  readonly valid: true;
  readonly code: string;
}

export interface ChallengeCreationResult {
  readonly challengeId: string;
  readonly challengeStatus: string;
  readonly phaseId: string;
  readonly attemptId: string;
  readonly tradingAccountId: string;
  readonly publicAccountId: string;
}

export interface ChallengeOrderChild {
  readonly orderId: string;
  readonly publicOrderId: string;
  readonly challenge?: ChallengeCreationResult;
}

export interface ChallengeOrderCreationResult {
  readonly checkoutId: string;
  readonly publicCheckoutId: string;
  readonly status: "AWAITING_PAYMENT" | "COMPLETED";
  readonly quantity: number;
  readonly unitBaseAmount: string;
  readonly unitDiscountAmount: string;
  readonly unitFinalAmount: string;
  readonly totalBaseAmount: string;
  readonly totalDiscountAmount: string;
  readonly totalFinalAmount: string;
  readonly currency: "USD";
  readonly promotionType: "NONE" | "COUPON" | "AFFILIATE";
  readonly orders: readonly ChallengeOrderChild[];
}

export interface ChallengeOrder {
  readonly id: string;
  readonly publicOrderId: string;
  readonly checkoutId: string;
  readonly publicCheckoutId: string;
  readonly challengeProductId: string;
  readonly status: string;
  readonly baseAmount: string;
  readonly discountAmount: string;
  readonly finalAmount: string;
  readonly currency: "USD";
  readonly quantity: number;
  readonly checkoutKind: "SINGLE" | "BUNDLE";
  readonly reservationExpiresAt: string | null;
  readonly createdAt: string;
  readonly completedAt: string | null;
}

export interface PaymentInitiation {
  readonly paymentId: string;
  readonly checkoutId: string;
  readonly status: PaymentStatusValue;
  readonly provider: PaymentProvider;
  readonly asset: PaymentAsset;
  readonly network: PaymentNetwork | null;
  readonly checkoutLink: string | null;
  readonly expiresAt: string | null;
}

export interface ChallengePaymentStatus extends PaymentInitiation {
  readonly providerStatus: string | null;
}

interface RequestOptions {
  readonly signal?: AbortSignal;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalidResponse(): ApiClientError {
  return new ApiClientError({
    status: 200,
    code: "INVALID_RESPONSE",
    message: "The service returned an invalid response.",
    validation: undefined,
  });
}

function record(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw invalidResponse();
  return value;
}

function envelopeData(value: unknown): unknown {
  return record(value)["data"];
}

function stringField(value: Record<string, unknown>, key: string): string {
  const field = value[key];
  if (typeof field !== "string" || field.length === 0) throw invalidResponse();
  return field;
}

function decimalField(value: Record<string, unknown>, key: string): string {
  const field = stringField(value, key);
  if (!DECIMAL_STRING_PATTERN.test(field)) throw invalidResponse();
  return field;
}

function nullableStringField(value: Record<string, unknown>, key: string): string | null {
  const field = value[key];
  if (field === null) return null;
  if (typeof field !== "string" || field.length === 0) throw invalidResponse();
  return field;
}

function numberField(value: Record<string, unknown>, key: string): number {
  const field = value[key];
  if (typeof field !== "number" || !Number.isFinite(field)) throw invalidResponse();
  return field;
}

function trueField(value: Record<string, unknown>, key: string): true {
  if (value[key] !== true) throw invalidResponse();
  return true;
}

function parseChallengeCreation(value: unknown): ChallengeCreationResult {
  const item = record(value);
  return Object.freeze({
    challengeId: stringField(item, "challengeId"),
    challengeStatus: stringField(item, "challengeStatus"),
    phaseId: stringField(item, "phaseId"),
    attemptId: stringField(item, "attemptId"),
    tradingAccountId: stringField(item, "tradingAccountId"),
    publicAccountId: stringField(item, "publicAccountId"),
  });
}

function parseOrderChild(value: unknown): ChallengeOrderChild {
  const item = record(value);
  const challenge = item["challenge"];
  return Object.freeze({
    orderId: stringField(item, "orderId"),
    publicOrderId: stringField(item, "publicOrderId"),
    ...(challenge === undefined ? {} : { challenge: parseChallengeCreation(challenge) }),
  });
}

function parseOrderCreation(value: unknown): ChallengeOrderCreationResult {
  const item = record(value);
  const rawOrders = item["orders"];
  const status = item["status"];
  const currency = item["currency"];
  const promotionType = item["promotionType"];
  if (
    (status !== "AWAITING_PAYMENT" && status !== "COMPLETED") ||
    currency !== "USD" ||
    (promotionType !== "NONE" && promotionType !== "COUPON" && promotionType !== "AFFILIATE") ||
    !Array.isArray(rawOrders) ||
    rawOrders.length === 0
  ) {
    throw invalidResponse();
  }

  return Object.freeze({
    checkoutId: stringField(item, "checkoutId"),
    publicCheckoutId: stringField(item, "publicCheckoutId"),
    status,
    quantity: numberField(item, "quantity"),
    unitBaseAmount: decimalField(item, "unitBaseAmount"),
    unitDiscountAmount: decimalField(item, "unitDiscountAmount"),
    unitFinalAmount: decimalField(item, "unitFinalAmount"),
    totalBaseAmount: decimalField(item, "totalBaseAmount"),
    totalDiscountAmount: decimalField(item, "totalDiscountAmount"),
    totalFinalAmount: decimalField(item, "totalFinalAmount"),
    currency,
    promotionType,
    orders: Object.freeze(rawOrders.map(parseOrderChild)),
  });
}

function parseOrder(value: unknown): ChallengeOrder {
  const item = record(value);
  if (item["currency"] !== "USD") throw invalidResponse();
  return Object.freeze({
    id: stringField(item, "id"),
    publicOrderId: stringField(item, "publicOrderId"),
    checkoutId: stringField(item, "checkoutId"),
    publicCheckoutId: stringField(item, "publicCheckoutId"),
    challengeProductId: stringField(item, "challengeProductId"),
    status: stringField(item, "status"),
    baseAmount: decimalField(item, "baseAmount"),
    discountAmount: decimalField(item, "discountAmount"),
    finalAmount: decimalField(item, "finalAmount"),
    currency: "USD",
    quantity: numberField(item, "quantity"),
    checkoutKind: item["checkoutKind"] === "BUNDLE" ? "BUNDLE" : "SINGLE",
    reservationExpiresAt:
      item["reservationExpiresAt"] === undefined
        ? null
        : nullableStringField(item, "reservationExpiresAt"),
    createdAt: stringField(item, "createdAt"),
    completedAt: nullableStringField(item, "completedAt"),
  });
}

function paymentStatus(value: unknown): PaymentStatusValue {
  if (
    value !== "CREATED" &&
    value !== "CREATE_UNKNOWN" &&
    value !== "AWAITING_PAYMENT" &&
    value !== "DETECTED" &&
    value !== "CONFIRMING" &&
    value !== "CONFIRMED" &&
    value !== "MISMATCH_REVIEW" &&
    value !== "MANUAL_REVIEW" &&
    value !== "EXPIRED" &&
    value !== "FAILED" &&
    value !== "REFUNDED"
  ) {
    throw invalidResponse();
  }
  return value;
}

function paymentAsset(value: unknown): PaymentAsset {
  if (value !== "CRYPTO" && value !== "BTC" && value !== "USDT") throw invalidResponse();
  return value;
}

function paymentNetwork(value: unknown): PaymentNetwork | null {
  if (value === null) return null;
  if (
    value !== "NOWPAYMENTS_HOSTED" &&
    value !== "PLISIO_HOSTED" &&
    value !== "BITCOIN_MAINNET" &&
    value !== "TRON_TRC20" &&
    value !== "POLYGON_POS" &&
    value !== "BSC_BEP20"
  ) {
    throw invalidResponse();
  }
  return value;
}

function paymentProvider(value: unknown): PaymentProvider {
  const provider = PAYMENT_PROVIDERS.find((candidate) => candidate === value);
  if (provider === undefined) throw invalidResponse();
  return provider;
}

function checkoutLink(value: Record<string, unknown>): string | null {
  const link = nullableStringField(value, "checkoutLink");
  if (link === null) return null;
  let parsed: URL;
  try {
    parsed = new URL(link);
  } catch {
    throw invalidResponse();
  }
  const localDevelopmentHost =
    parsed.hostname === "localhost" ||
    parsed.hostname === "127.0.0.1" ||
    parsed.hostname === "[::1]";
  if (
    (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && localDevelopmentHost)) ||
    parsed.username.length > 0 ||
    parsed.password.length > 0
  ) {
    throw invalidResponse();
  }
  return link;
}

function parsePaymentInitiation(value: unknown): PaymentInitiation {
  const item = record(value);
  return Object.freeze({
    paymentId: stringField(item, "paymentId"),
    checkoutId: stringField(item, "checkoutId"),
    status: paymentStatus(item["status"]),
    provider: paymentProvider(item["provider"]),
    asset: paymentAsset(item["asset"]),
    network: paymentNetwork(item["network"]),
    checkoutLink: checkoutLink(item),
    expiresAt: nullableStringField(item, "expiresAt"),
  });
}

function parsePaymentStatus(value: unknown): ChallengePaymentStatus {
  const item = record(value);
  return Object.freeze({
    ...parsePaymentInitiation(item),
    providerStatus: nullableStringField(item, "providerStatus"),
  });
}

function parseCoupon(value: unknown): CouponValidation {
  const item = record(value);
  return Object.freeze({
    valid: trueField(item, "valid"),
    code: stringField(item, "code"),
    baseAmount: decimalField(item, "baseAmount"),
    discountAmount: decimalField(item, "discountAmount"),
    finalAmount: decimalField(item, "finalAmount"),
  });
}

function parseAffiliate(value: unknown): AffiliateValidation {
  const item = record(value);
  return Object.freeze({
    valid: trueField(item, "valid"),
    code: stringField(item, "code"),
  });
}

export function createCommerceIdempotencyKey(scope: "order" | "payment"): string {
  if (globalThis.crypto?.randomUUID === undefined) {
    throw new Error("Secure idempotency key generation is unavailable.");
  }
  return [scope, globalThis.crypto.randomUUID()].join("-");
}

export async function validateCoupon(
  challengeProductId: string,
  couponCode: string,
  client: ApiClient = createPublicApiClient(),
): Promise<CouponValidation> {
  const response = await client.request<unknown>("/api/v1/checkout/coupon/validate", {
    method: "POST",
    json: { challengeProductId, couponCode },
  });
  return parseCoupon(envelopeData(response));
}

export async function validateAffiliate(
  challengeProductId: string,
  affiliateCode: string,
  client: ApiClient = createPublicApiClient(),
): Promise<AffiliateValidation> {
  const response = await client.request<unknown>("/api/v1/checkout/affiliate/validate", {
    method: "POST",
    json: { challengeProductId, affiliateCode },
  });
  return parseAffiliate(envelopeData(response));
}

export async function createChallengeOrder(
  input:
    | Readonly<{
        challengeProductId: string;
        quantity: 1;
        couponCode?: string;
        affiliateCode?: string;
      }>
    | Readonly<{
        items: readonly Readonly<{ challengeProductId: string; quantity: number }>[];
      }>,
  idempotencyKey: string,
  client: ApiClient = createPublicApiClient(),
): Promise<ChallengeOrderCreationResult> {
  const response = await client.request<unknown>("/api/v1/challenge-orders", {
    method: "POST",
    headers: { "idempotency-key": idempotencyKey },
    json: input,
  });
  return parseOrderCreation(envelopeData(response));
}

export async function listChallengeOrders(
  options: RequestOptions = {},
  client: ApiClient = createPublicApiClient(),
): Promise<readonly ChallengeOrder[]> {
  const response = await client.request<unknown>("/api/v1/challenge-orders", options);
  const data = envelopeData(response);
  if (!Array.isArray(data)) throw invalidResponse();
  return Object.freeze(data.map(parseOrder));
}

export async function getChallengeOrder(
  orderId: string,
  options: RequestOptions = {},
  client: ApiClient = createPublicApiClient(),
): Promise<ChallengeOrder> {
  const response = await client.request<unknown>(
    `/api/v1/challenge-orders/${encodeURIComponent(orderId)}`,
    options,
  );
  return parseOrder(envelopeData(response));
}

export async function initiateChallengePayment(
  checkoutId: string,
  idempotencyKey: string,
  client: ApiClient = createPublicApiClient(),
  acceptCheckoutPolicies = false,
): Promise<PaymentInitiation> {
  const response = await client.request<unknown>(
    `/api/v1/challenge-checkouts/${encodeURIComponent(checkoutId)}/payments`,
    {
      method: "POST",
      headers: { "idempotency-key": idempotencyKey },
      json: acceptCheckoutPolicies ? { acceptCheckoutPolicies: true } : {},
    },
  );
  return parsePaymentInitiation(envelopeData(response));
}

export async function getChallengePaymentStatus(
  checkoutId: string,
  options: RequestOptions = {},
  client: ApiClient = createPublicApiClient(),
): Promise<ChallengePaymentStatus> {
  const response = await client.request<unknown>(
    `/api/v1/challenge-checkouts/${encodeURIComponent(checkoutId)}/payment`,
    options,
  );
  return parsePaymentStatus(envelopeData(response));
}
