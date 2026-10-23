import { createHmac } from "node:crypto";
import { rawRequest } from "./http.mjs";
import { state } from "./stack.mjs";

/** The mock provider's historical public callback secret; S-03 makes the API refuse it. */
export const PUBLIC_MOCK_SECRET = "mock-plisio-secret";

/** The run-scoped secret the mock-provider API was started with (MOCK_PAYMENT_CALLBACK_SECRET). */
export const mockSecret = () => state.secrets.mockCallback;

export function signedCallback(payload, secret) {
  const verify_hash = createHmac("sha1", secret).update(JSON.stringify(payload)).digest("hex");
  return JSON.stringify({ ...payload, verify_hash });
}

export function completedPayload({
  txnId,
  orderNumber,
  amount,
  currency = "USD",
  status = "completed",
}) {
  return {
    ipn_type: "invoice",
    txn_id: txnId,
    order_number: orderNumber,
    status,
    source_amount: amount,
    source_currency: currency,
    amount: "0.00100000",
    invoice_total_sum: "0.00100000",
    psys_cid: "BTC",
    currency: "BTC",
    received_amount: "0.00100000",
    confirmations: 6,
  };
}

export function postCallback(base, body, headers = {}) {
  return rawRequest(base, {
    method: "POST",
    path: "/api/v1/webhooks/payments/plisio?json=true",
    headers: {
      "content-type": "application/json",
      "user-agent": `sec-${Math.random()}`,
      ...headers,
    },
    body,
  });
}
