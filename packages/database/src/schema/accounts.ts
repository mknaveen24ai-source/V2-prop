import type { AccountId, UserId, AccountStatus } from "@propfirm/shared";

export interface AccountEntity {
  readonly id: AccountId;
  readonly userId: UserId;
  readonly accountNumber: string;
  readonly status: AccountStatus;
  readonly startingBalance: string;
  readonly currentBalance: string;
  readonly currentEquity: string;
  readonly leverage: number;
  readonly currency: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}
