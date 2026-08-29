import type { PayoutId, UserId, AccountId } from "@propfirm/shared";

export interface PayoutEntity {
  readonly id: PayoutId;
  readonly userId: UserId;
  readonly accountId: AccountId;
  readonly amount: string;
  readonly currency: string;
  readonly status: string;
  readonly payoutMethod: string;
  readonly payoutDestination: string;
  readonly requestedAt: Date;
  readonly processedAt?: Date | null;
}
