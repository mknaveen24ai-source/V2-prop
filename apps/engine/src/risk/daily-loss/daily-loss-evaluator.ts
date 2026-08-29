import type { AccountId } from "@propfirm/contracts";

export interface DailyLossCheckResult {
  readonly isBreached: boolean;
  readonly currentLoss: number;
  readonly maxAllowedLoss: number;
}

export class DailyLossEvaluator {
  public evaluate(
    _accountId: AccountId,
    _startingEquityDay: number,
    _currentEquity: number,
    _maxDailyLossPercent: number,
  ): DailyLossCheckResult {
    return {
      isBreached: false,
      currentLoss: 0,
      maxAllowedLoss: 0,
    };
  }
}
