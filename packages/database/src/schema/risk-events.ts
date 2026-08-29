import type { AccountId } from "@propfirm/shared";

export interface RiskEventEntity {
  readonly id: string;
  readonly accountId: AccountId;
  readonly type: string;
  readonly details: string; // JSON string representation
  readonly triggeredAt: Date;
}
