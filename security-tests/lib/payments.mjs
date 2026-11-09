import { createHmac } from "node:crypto";
import { rawRequest } from "./http.mjs";
import { apiClient, state } from "./stack.mjs";

/** The mock provider's historical public callback secret; S-03 makes the API refuse it. */
export const PUBLIC_MOCK_SECRET = "mock-plisio-secret";

export const IPN_PATH = "/api/v1/webhooks/payments/nowpayments";
export const IPN_SIGNATURE_HEADER = "x-nowpayments-sig";

/** The run-scoped secret the mock-provider API was started with (MOCK_PAYMENT_CALLBACK_SECRET). */
export const mockSecret = () => state.secrets.mockCallback;

/** The run-scoped IPN secret the NOWPayments-provider API was started with. */
export const nowpaymentsIpnSecret = () => state.secrets.nowpaymentsIpn;

/** Candidate canonicalizations of the signed body (mirrors the providers package profiles). */
function sortedRecursive(value) {
  if (Array.isArray(value)) return `[${value.map(sortedRecursive).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${sortedRecursive(value[key])}`)
      .join(",")}}`;
  return JSON.stringify(value);
}

/** HMAC-SHA512 of the canonical body. `profile` is the documented recursive-sort by default. */
export function signIpn(rawBody, secret, profile = "SORTED_RECURSIVE_JS_NUMBERS") {
  const parsed = JSON.parse(rawBody);
  const canonical =
    profile === "SORTED_TOP_LEVEL_JS_NUMBERS"
      ? JSON.stringify(parsed, Object.keys(parsed).sort())
      : sortedRecursive(parsed);
  return createHmac("sha512", secret).update(canonical).digest("hex");
}

/**
 * A NOWPayments-shaped IPN body. The IPN only triggers an authenticated retrieval from the
 * provider, so the claims here are not what settles the payment (the fake provider record is).
 */
export function ipnPayload({
  paymentId,
  orderId,
  invoiceId = null,
  status = "finished",
  priceAmount,
  payAmount = "0.00100000",
  actuallyPaid = "0.00100000",
  parentPaymentId = null,
}) {
  return {
    payment_id: paymentId,
    payment_status: status,
    order_id: orderId,
    invoice_id: invoiceId,
    parent_payment_id: parentPaymentId,
    price_amount: priceAmount,
    price_currency: "usd",
    pay_currency: "btc",
    pay_amount: payAmount,
    actually_paid: actuallyPaid,
    outcome_amount: "0.00099000",
    outcome_currency: "btc",
    network: "btc",
    updated_at: new Date().toISOString(),
  };
}

/** Raw JSON body and signature for a payload, signed with `secret` (default: the NP-path secret). */
export function signedIpn(payload, secret = nowpaymentsIpnSecret(), profile) {
  const body = JSON.stringify(payload);
  return { body, signature: signIpn(body, secret, profile) };
}

export function postIpn(base, body, signature, headers = {}) {
  return rawRequest(base, {
    method: "POST",
    path: IPN_PATH,
    headers: {
      "content-type": "application/json",
      "user-agent": `sec-${Math.random()}`,
      ...(signature === undefined ? {} : { [IPN_SIGNATURE_HEADER]: signature }),
      ...headers,
    },
    body,
  });
}

// ---- fake NOWPayments control (security-tests/lib/fake-nowpayments.mjs) -----------------------

const control = async (path, init) => {
  const response = await fetch(`${state.urls.fakeNowpayments}${path}`, init);
  return response.json();
};

export const fakeInvoices = () => control("/__invoices");
export const fakePayments = () => control("/__payments");
export const fakeReset = () => control("/__reset", { method: "POST" });
export const fakeSetCoins = (currencies) =>
  control("/__coins", { method: "POST", body: JSON.stringify({ currencies }) });

/** Creates or updates a provider payment record (fields are provider-shaped, amounts exact strings). */
export const putFakePayment = (record) =>
  control("/__payments", { method: "POST", body: JSON.stringify(record) });

/** Controllable provider scenarios; each returns the stored provider record. */
export const fakeScenarios = {
  finished: (orderId, extra = {}) => putFakePayment({ order_id: orderId, ...extra }),
  /** Provider reports `finished` although less than the required amount arrived. */
  underpaidFinished: (orderId, extra = {}) =>
    putFakePayment({
      order_id: orderId,
      payment_status: "finished",
      actually_paid: "0.00050000",
      outcome_amount: "0.00049500",
      ...extra,
    }),
  partiallyPaid: (orderId, extra = {}) =>
    putFakePayment({
      order_id: orderId,
      payment_status: "partially_paid",
      actually_paid: "0.00050000",
      outcome_amount: "0.00049500",
      ...extra,
    }),
  /** A repeated-deposit child of an existing provider payment. */
  child: (orderId, parentPaymentId, extra = {}) =>
    putFakePayment({
      order_id: orderId,
      parent_payment_id: parentPaymentId,
      origin_type: "REPEATED",
      pay_amount: "0.00050000",
      actually_paid: "0.00050000",
      ...extra,
    }),
};

/** The NOWPayments-provider API client sharing a trader's session cookies (not behind Caddy). */
export function nowpaymentsClient(trader) {
  const client = apiClient(state.urls.apiNowpayments, state.origins.trader);
  client.cookies = trader.client.cookies;
  return client;
}

/**
 * Registers a finished provider payment for `payment` (as returned by the payments endpoint) and
 * delivers the signed IPN to the NOWPayments-provider API. Returns the IPN response and the record.
 */
export async function settleViaFake(payment, scenario = "finished", extra = {}) {
  const orderId = payment.paymentId;
  const record = await fakeScenarios[scenario](orderId, extra);
  const { body, signature } = signedIpn(
    ipnPayload({
      paymentId: record.payment_id,
      orderId,
      invoiceId: record.invoice_id,
      status: record.payment_status,
      priceAmount: record.price_amount,
      payAmount: record.pay_amount,
      actuallyPaid: record.actually_paid,
      parentPaymentId: record.parent_payment_id,
    }),
  );
  const response = await postIpn(state.urls.apiNowpayments, body, signature);
  return { response, record, body, signature };
}

/**
 * Runs one inbox plus pending-payment reconciliation pass on the NOWPayments-provider API, exactly
 * as the Worker does (the stack starts no Worker unless SEC_WORKER=true).
 */
export function reconcileNow() {
  return rawRequest(state.urls.apiNowpayments.replace(/\/api\/v1$/, ""), {
    method: "POST",
    path: "/api/v1/internal/payments/reconcile",
    headers: { authorization: `Bearer ${state.secrets.internal}` },
  });
}
