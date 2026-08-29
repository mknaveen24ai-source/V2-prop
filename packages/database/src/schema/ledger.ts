import type { UserId, AccountId } from "@propfirm/shared";

export interface LedgerEntryEntity {
  readonly id: string;
  readonly userId: UserId;
  readonly accountId?: AccountId | null;
  readonly amount: string;
  readonly currency: string;
  readonly type: string;
  readonly referenceId: string;
  readonly description: string;
  readonly createdAt: Date;
}
