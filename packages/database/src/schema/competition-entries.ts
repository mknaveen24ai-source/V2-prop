import type { CompetitionId, UserId, AccountId } from "@propfirm/shared";

export interface CompetitionEntryEntity {
  readonly id: string;
  readonly competitionId: CompetitionId;
  readonly userId: UserId;
  readonly accountId: AccountId;
  readonly rank: number;
  readonly startingBalance: string;
  readonly currentEquity: string;
  readonly registeredAt: Date;
}
