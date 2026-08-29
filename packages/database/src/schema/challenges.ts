import type { ChallengeId, AccountId, ChallengePhase } from "@propfirm/shared";

export interface ChallengeEntity {
  readonly id: ChallengeId;
  readonly accountId: AccountId;
  readonly phase: ChallengePhase;
  readonly startingBalance: string;
  readonly currentEquity: string;
  readonly highWaterMark: string;
  readonly currentDailyLoss: string;
  readonly currentTotalLoss: string;
  readonly profitTarget: string;
  readonly isBreached: boolean;
  readonly isPassed: boolean;
  readonly tradingDaysCount: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}
