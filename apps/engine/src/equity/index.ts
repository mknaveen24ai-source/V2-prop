import type { AccountId } from "@propfirm/contracts";

export interface IEquityTracker {
  getCurrentEquity(accountId: AccountId): Promise<number>;
  updateEquity(accountId: AccountId, equity: number): Promise<void>;
}

export class EquityTracker implements IEquityTracker {
  public async getCurrentEquity(_accountId: AccountId): Promise<number> {
    return 0;
  }

  public async updateEquity(
    _accountId: AccountId,
    _equity: number,
  ): Promise<void> {}
}
