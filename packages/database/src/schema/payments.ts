import type { PaymentId, UserId } from "@propfirm/shared";

export interface PaymentEntity {
  readonly id: PaymentId;
  readonly userId: UserId;
  readonly amount: string;
  readonly currency: string;
  readonly status: string;
  readonly provider: string;
  readonly providerTransactionId?: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}
