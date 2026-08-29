import type {
  PaymentId,
  UserId,
  MonetaryAmount,
  ISODateString,
} from "@propfirm/shared";

export type PaymentStatus = "PENDING" | "SUCCEEDED" | "FAILED" | "REFUNDED";

export interface CreatePaymentIntentRequestDto {
  readonly challengeId: string;
  readonly currency: string;
  readonly returnUrl: string;
}

export interface PaymentTransactionDto {
  readonly id: PaymentId;
  readonly userId: UserId;
  readonly amount: MonetaryAmount;
  readonly status: PaymentStatus;
  readonly provider: string;
  readonly providerTransactionId?: string;
  readonly createdAt: ISODateString;
}
