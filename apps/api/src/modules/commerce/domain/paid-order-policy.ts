import { commerceError } from "./commerce-domain.js";

export interface PaidOrderPaymentAuthority {
  readonly status: string;
  readonly purpose: string;
  readonly challengeOrderId: string | null;
}

export function assertPaymentAuthorizesPaidOrder(
  payment: PaidOrderPaymentAuthority | undefined,
  orderId: string,
): void {
  if (payment === undefined || payment.status !== "CONFIRMED") {
    throw commerceError("PAYMENT_NOT_CONFIRMED", "A durable CONFIRMED Payment is required");
  }
  if (payment.purpose !== "CHALLENGE_PURCHASE") {
    throw commerceError("PAYMENT_PURPOSE_INVALID", "Payment purpose is not CHALLENGE_PURCHASE");
  }
  if (payment.challengeOrderId !== orderId) {
    throw commerceError("PAYMENT_ORDER_MISMATCH", "Payment does not belong to this order");
  }
}
