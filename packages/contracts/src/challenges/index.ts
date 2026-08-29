import type {
  ChallengeId,
  AccountId,
  ChallengePhase,
  MonetaryAmount,
  ISODateString,
} from "@propfirm/shared";

export interface ChallengeRuleDto {
  readonly maxDailyLossPercent: number;
  readonly maxTotalLossPercent: number;
  readonly profitTargetPercent: number;
  readonly minTradingDays: number;
  readonly maxTradingDays: number | null;
}

export interface ChallengeProgressDto {
  readonly id: ChallengeId;
  readonly accountId: AccountId;
  readonly phase: ChallengePhase;
  readonly startingBalance: MonetaryAmount;
  readonly currentEquity: MonetaryAmount;
  readonly highWaterMark: MonetaryAmount;
  readonly currentDailyLoss: MonetaryAmount;
  readonly currentTotalLoss: MonetaryAmount;
  readonly profitTarget: MonetaryAmount;
  readonly tradingDaysCount: number;
  readonly isBreached: boolean;
  readonly isPassed: boolean;
  readonly updatedAt: ISODateString;
}
