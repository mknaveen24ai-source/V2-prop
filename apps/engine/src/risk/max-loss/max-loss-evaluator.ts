import type { AccountId } from "@propfirm/contracts";

export interface MaxLossCheckResult {
  readonly isBreached: boolean;
  readonly currentTotalLoss: number;
  readonly maxAllowedLoss: number;
}

export class MaxLossEvaluator {
  public evaluate(
    _accountId: AccountId,
    _initialBalance: number,
    _currentEquity: number,
    _maxTotalLossPercent: number,
  ): MaxLossCheckResult {
    return {
      isBreached: false,
      currentTotalLoss: 0,
      maxAllowedLoss: 0,
    };
  }
}
