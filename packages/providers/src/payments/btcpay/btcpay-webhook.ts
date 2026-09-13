import { createHmac, timingSafeEqual } from "node:crypto";
import { PaymentProviderError, type PaymentWebhookEvent } from "../payment-provider.js";
import { btcPayWebhookSchema } from "./btcpay-schemas.js";

const SIGNATURE_PATTERN = /^sha256=([0-9a-fA-F]{64})$/;

export function verifyBtcPayWebhook(
  rawBody: Buffer,
  signature: string | undefined,
  secret: string,
): PaymentWebhookEvent {
  const match = signature === undefined ? null : SIGNATURE_PATTERN.exec(signature);
  if (match === null) {
    throw new PaymentProviderError(
      "PAYMENT_WEBHOOK_INVALID",
      "BTCPay webhook signature is invalid",
      false,
    );
  }
  const suppliedHex = match[1];
  if (suppliedHex === undefined) {
    throw new PaymentProviderError(
      "PAYMENT_WEBHOOK_INVALID",
      "BTCPay webhook signature is invalid",
      false,
    );
  }
  const supplied = Buffer.from(suppliedHex, "hex");
  const expected = createHmac("sha256", secret).update(rawBody).digest();
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    throw new PaymentProviderError(
      "PAYMENT_WEBHOOK_INVALID",
      "BTCPay webhook signature is invalid",
      false,
    );
  }

  let decoded: unknown;
  try {
    decoded = JSON.parse(rawBody.toString("utf8")) as unknown;
  } catch (error: unknown) {
    throw new PaymentProviderError(
      "PAYMENT_WEBHOOK_INVALID",
      "BTCPay webhook body is invalid",
      false,
      false,
      { cause: error },
    );
  }
  const parsed = btcPayWebhookSchema.safeParse(decoded);
  if (!parsed.success) {
    throw new PaymentProviderError(
      "PAYMENT_WEBHOOK_INVALID",
      "BTCPay webhook body is invalid",
      false,
      false,
      { cause: parsed.error },
    );
  }
  return Object.freeze({
    deliveryId: parsed.data.deliveryId,
    originalDeliveryId: parsed.data.originalDeliveryId ?? null,
    isRedelivery: parsed.data.isRedelivery ?? false,
    type: parsed.data.type,
    storeId: parsed.data.storeId,
    invoiceId: parsed.data.invoiceId,
    manuallyMarked: parsed.data.manuallyMarked,
    overPaid: parsed.data.overPaid,
  });
}
