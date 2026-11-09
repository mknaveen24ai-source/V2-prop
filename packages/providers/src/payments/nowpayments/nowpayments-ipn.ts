import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import {
  PaymentProviderError,
  type PaymentCallbackClaims,
  type PaymentCallbackEvent,
  type PaymentProviderErrorCode,
} from "../payment-provider.js";
import {
  CRYPTO_INTEGER_DIGITS,
  CRYPTO_SCALE,
  LosslessNumber,
  USD_INTEGER_DIGITS,
  USD_SCALE,
  exactNumeric,
  idToken,
  parseLosslessJson,
  type LosslessValue,
} from "./lossless-json.js";
import { nowPaymentsIpnSchema } from "./nowpayments-schemas.js";

/**
 * Candidate serializations of the signed body. The exact byte string NOWPayments signs is not
 * verified against a live callback, so verification tries every known profile (or only the pinned
 * one). The callback only triggers an authenticated retrieval, so this is not a settlement proof.
 */
export const NOWPAYMENTS_IPN_SIGNATURE_PROFILES = [
  "SORTED_RECURSIVE_JS_NUMBERS",
  "SORTED_RECURSIVE_RAW_TOKENS",
  "SORTED_TOP_LEVEL_JS_NUMBERS",
] as const;
export type NowPaymentsIpnSignatureProfile = (typeof NOWPAYMENTS_IPN_SIGNATURE_PROFILES)[number];

export const NOWPAYMENTS_IPN_SIGNATURE_HEADER = "x-nowpayments-sig";
export const DEFAULT_IPN_MAX_BODY_BYTES = 262_144;

export interface NowPaymentsIpnOptions {
  readonly secret: string;
  /** When set, only this profile is tried. Unset tries all profiles in the fixed order. */
  readonly signatureProfile?: NowPaymentsIpnSignatureProfile | undefined;
  readonly maxBodyBytes?: number | undefined;
}

function invalid(message: string): PaymentProviderError {
  return new PaymentProviderError("PAYMENT_CALLBACK_INVALID", message, false);
}

/** The minimum a signed but unusable callback still proves: which provider payment to look up. */
export interface NowPaymentsIpnUnusableTrigger {
  readonly providerPaymentId: string;
  readonly signatureProfile: NowPaymentsIpnSignatureProfile;
  /** SHA-256 hex of the exact raw body. */
  readonly fingerprint: string;
}

/**
 * NP-FIX M1: the HMAC matched (the sender is authentic) but the claims could not be normalized
 * (schema failure, unsupported precision, a negative amount). This is NOT a signature failure.
 * `trigger` is the authenticated payment id when one can be read safely, else null. The claims are
 * never trusted: a trigger only starts an authenticated retrieval.
 */
export class NowPaymentsIpnUnusableError extends PaymentProviderError {
  constructor(
    code: PaymentProviderErrorCode,
    readonly reason: string,
    readonly trigger: NowPaymentsIpnUnusableTrigger | null,
    cause: unknown,
  ) {
    super(code, "NOWPayments callback claims are unusable", false, false, { cause });
  }
}

function unusableTrigger(
  tree: { readonly [key: string]: LosslessValue },
  profile: NowPaymentsIpnSignatureProfile,
  rawBody: Buffer,
): NowPaymentsIpnUnusableTrigger | null {
  const id = idToken.safeParse(tree["payment_id"]);
  if (!id.success) return null;
  return Object.freeze({
    providerPaymentId: id.data,
    signatureProfile: profile,
    fingerprint: createHash("sha256").update(rawBody).digest("hex"),
  });
}

function emitSortedRecursive(value: LosslessValue, rawTokens: boolean): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "string") return JSON.stringify(value);
  if (value instanceof LosslessNumber) {
    return rawTokens ? value.raw : JSON.stringify(Number(value.raw));
  }
  if (Array.isArray(value)) {
    return `[${(value as readonly LosslessValue[])
      .map((item) => emitSortedRecursive(item, rawTokens))
      .join(",")}]`;
  }
  const record = value as { readonly [key: string]: LosslessValue };
  const keys = Object.keys(record).sort();
  return `{${keys
    .map(
      (key) =>
        `${JSON.stringify(key)}:${emitSortedRecursive(record[key] as LosslessValue, rawTokens)}`,
    )
    .join(",")}}`;
}

/** The canonical string a profile signs. Pure; exported for fixtures and the mock signer. */
export function canonicalizeForSignature(
  profile: NowPaymentsIpnSignatureProfile,
  rawBody: string,
  parsed: LosslessValue,
): string {
  switch (profile) {
    case "SORTED_RECURSIVE_JS_NUMBERS":
      return emitSortedRecursive(parsed, false);
    case "SORTED_RECURSIVE_RAW_TOKENS":
      return emitSortedRecursive(parsed, true);
    case "SORTED_TOP_LEVEL_JS_NUMBERS": {
      // Mirrors the guide expression JSON.stringify(params, Object.keys(params).sort()). The array
      // replacer is a property allow-list at every depth, which is what the guide's code does.
      const params = JSON.parse(rawBody) as Record<string, unknown>;
      return JSON.stringify(params, Object.keys(params).sort());
    }
  }
}

export function computeIpnSignature(
  secret: string,
  profile: NowPaymentsIpnSignatureProfile,
  rawBody: string,
): string {
  const parsed = parseLosslessJson(rawBody);
  return createHmac("sha512", secret)
    .update(canonicalizeForSignature(profile, rawBody, parsed))
    .digest("hex");
}

function singleHeader(header: string | readonly string[] | undefined): string {
  if (header === undefined) throw invalid("NOWPayments callback signature header is missing");
  if (typeof header !== "string")
    throw invalid("NOWPayments callback signature header is repeated");
  if (!/^[a-fA-F0-9]{128}$/.test(header)) {
    throw invalid("NOWPayments callback signature header is malformed");
  }
  return header.toLowerCase();
}

function decodeStrict(rawBody: Buffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(rawBody);
  } catch {
    throw invalid("NOWPayments callback body is not valid UTF-8");
  }
}

/**
 * Verifies the HMAC-SHA512 signature over the exact raw body (single header, 128 hex characters,
 * constant-time compare over equal-length buffers) and returns the normalized claims. Throws
 * `PAYMENT_CALLBACK_INVALID` for any structural or signature failure, and
 * `NowPaymentsIpnUnusableError` (not a signature failure) when the HMAC matched but the claims
 * cannot be normalized.
 */
export function verifyNowPaymentsIpn(
  rawBody: Buffer,
  signatureHeader: string | readonly string[] | undefined,
  options: NowPaymentsIpnOptions,
): PaymentCallbackEvent {
  const signature = singleHeader(signatureHeader);
  const maxBytes = options.maxBodyBytes ?? DEFAULT_IPN_MAX_BODY_BYTES;
  if (rawBody.length === 0 || rawBody.length > maxBytes) {
    throw invalid("NOWPayments callback body size is invalid");
  }
  const text = decodeStrict(rawBody);
  let parsedTree: LosslessValue;
  try {
    parsedTree = parseLosslessJson(text, { maxLength: maxBytes });
  } catch {
    throw invalid("NOWPayments callback body is not valid JSON");
  }
  if (parsedTree === null || typeof parsedTree !== "object" || Array.isArray(parsedTree)) {
    throw invalid("NOWPayments callback body must be a JSON object");
  }

  const profiles =
    options.signatureProfile === undefined
      ? NOWPAYMENTS_IPN_SIGNATURE_PROFILES
      : [options.signatureProfile];
  const supplied = Buffer.from(signature, "hex");
  let matched: NowPaymentsIpnSignatureProfile | null = null;
  // Every profile is evaluated (no early exit) so timing does not reveal which one matched.
  for (const profile of profiles) {
    const expected = createHmac("sha512", options.secret)
      .update(canonicalizeForSignature(profile, text, parsedTree))
      .digest();
    const equal = expected.length === supplied.length && timingSafeEqual(expected, supplied);
    if (equal && matched === null) matched = profile;
  }
  if (matched === null) throw invalid("NOWPayments callback signature is invalid");

  const tree = parsedTree as { readonly [key: string]: LosslessValue };
  const claims = nowPaymentsIpnSchema.safeParse(parsedTree);
  if (!claims.success) {
    throw new NowPaymentsIpnUnusableError(
      "PAYMENT_PROVIDER_BAD_RESPONSE",
      "CLAIMS_SCHEMA_INVALID",
      unusableTrigger(tree, matched, rawBody),
      claims.error,
    );
  }
  const body = claims.data;
  const usd = (token: string | null): string | null =>
    token === null ? null : exactNumeric(token, USD_SCALE, USD_INTEGER_DIGITS);
  const crypto = (token: string | null): string | null =>
    token === null ? null : exactNumeric(token, CRYPTO_SCALE, CRYPTO_INTEGER_DIGITS);

  let normalized: PaymentCallbackClaims;
  try {
    normalized = Object.freeze({
      providerPaymentId: body.payment_id,
      providerInvoiceId: body.invoice_id,
      parentPaymentId: body.parent_payment_id,
      orderId: body.order_id,
      status: body.payment_status,
      priceAmount: usd(body.price_amount),
      priceCurrency: body.price_currency,
      payCurrency: body.pay_currency,
      payAmount: crypto(body.pay_amount),
      actuallyPaid: crypto(body.actually_paid),
      outcomeAmount: crypto(body.outcome_amount),
      outcomeCurrency: body.outcome_currency,
      network: body.network,
      updatedAt: body.updated_at,
    });
  } catch (error: unknown) {
    throw new NowPaymentsIpnUnusableError(
      error instanceof PaymentProviderError ? error.code : "PAYMENT_PROVIDER_BAD_RESPONSE",
      error instanceof PaymentProviderError ? error.code : "CLAIMS_NORMALIZATION_FAILED",
      unusableTrigger(tree, matched, rawBody),
      error,
    );
  }
  const financialIdentityInputs = Object.freeze([
    normalized.providerPaymentId,
    normalized.parentPaymentId,
    normalized.status.toLowerCase(),
    normalized.priceAmount,
    normalized.payAmount,
    normalized.actuallyPaid,
    normalized.outcomeAmount,
    normalized.payCurrency,
  ]);

  return Object.freeze({
    fingerprint: createHash("sha256").update(rawBody).digest("hex"),
    transactionId: normalized.providerPaymentId,
    orderId: normalized.orderId,
    status: normalized.status,
    amount: normalized.priceAmount,
    currency: normalized.priceCurrency,
    cryptoAmount: normalized.payAmount,
    cryptoCurrency: normalized.payCurrency,
    receivedAmount: normalized.actuallyPaid,
    confirmations: null,
    parentId: normalized.parentPaymentId,
    childIds: Object.freeze([]),
    switchId: null,
    providerInvoiceId: normalized.providerInvoiceId,
    signatureProfile: matched,
    claims: normalized,
    financialIdentity: createHash("sha256")
      .update(JSON.stringify(financialIdentityInputs))
      .digest("hex"),
    financialIdentityInputs,
  });
}
