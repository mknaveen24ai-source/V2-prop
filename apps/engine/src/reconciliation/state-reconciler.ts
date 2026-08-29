import type { AccountId } from "@propfirm/shared";

export interface IStateReconciler {
  reconcileAccount(accountId: AccountId): Promise<void>;
  reconcileAll(): Promise<void>;
}

export class StateReconciler implements IStateReconciler {
  public async reconcileAccount(_accountId: AccountId): Promise<void> {}
  public async reconcileAll(): Promise<void> {}
}
