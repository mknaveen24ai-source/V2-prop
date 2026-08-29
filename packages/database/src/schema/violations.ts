import type { AccountId } from "@propfirm/shared";

export interface ViolationEntity {
  readonly id: string;
  readonly accountId: AccountId;
  readonly ruleType: string;
  readonly thresholdValue: string;
  readonly actualValue: string;
  readonly triggeredAt: Date;
}
