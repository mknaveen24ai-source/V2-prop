import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { PaymentCallbackEvent } from "../payment-provider.js";
import { PaymentProviderError } from "../payment-provider.js";
import { plisioCallbackSchema } from "./plisio-schemas.js";

/** Implements Plisio's Node callback algorithm: JSON parse, remove verify_hash, JSON.stringify, HMAC-SHA1. */
export function verifyPlisioCallback(rawBody: Buffer, secretKey: string): PaymentCallbackEvent {
  let source: unknown;
  try {
    source = JSON.parse(rawBody.toString("utf8"));
  } catch {
    throw invalidCallback("Plisio callback body is not valid JSON");
  }
  if (source === null || Array.isArray(source) || typeof source !== "object") {
    throw invalidCallback("Plisio callback body must be a JSON object");
  }

  const parsed = plisioCallbackSchema.safeParse(source);
  if (!parsed.success) throw invalidCallback("Plisio callback payload is invalid");

  const unsigned = { ...(source as Record<string, unknown>) };
  delete unsigned["verify_hash"];
  const expected = createHmac("sha1", secretKey).update(JSON.stringify(unsigned)).digest();
  const supplied = Buffer.from(parsed.data.verify_hash, "hex");
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    throw invalidCallback("Plisio callback signature is invalid");
  }

  return Object.freeze({
    fingerprint: createHash("sha256").update(rawBody).digest("hex"),
    transactionId: parsed.data.txn_id,
    orderId: parsed.data.order_number,
    status: parsed.data.status,
    amount: parsed.data.source_amount,
    currency: parsed.data.source_currency,
    cryptoAmount: parsed.data.invoice_total_sum,
    cryptoCurrency: parsed.data.psys_cid ?? parsed.data.currency,
    receivedAmount: parsed.data.received_amount ?? parsed.data.amount,
    confirmations: parsed.data.confirmations,
    parentId: parsed.data.parent_id,
    childIds: Object.freeze([...parsed.data.child_ids]),
    switchId: parsed.data.switch_id,
  });
}

function invalidCallback(message: string): PaymentProviderError {
  return new PaymentProviderError("PAYMENT_CALLBACK_INVALID", message, false);
}
