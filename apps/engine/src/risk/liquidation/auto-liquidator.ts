import type { AccountId } from "@propfirm/contracts";

export interface IAutoLiquidator {
  liquidateAccount(accountId: AccountId, reason: string): Promise<void>;
}

export class AutoLiquidator implements IAutoLiquidator {
  public async liquidateAccount(
    _accountId: AccountId,
    _reason: string,
  ): Promise<void> {}
}
