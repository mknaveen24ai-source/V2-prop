import type { PositionDto, AccountId, PositionId } from "@propfirm/contracts";

export interface IPositionManager {
  getPositionsByAccount(accountId: AccountId): Promise<readonly PositionDto[]>;
  getPositionById(positionId: PositionId): Promise<PositionDto | null>;
  closePosition(positionId: PositionId): Promise<boolean>;
}

export class PositionManager implements IPositionManager {
  public async getPositionsByAccount(
    _accountId: AccountId,
  ): Promise<readonly PositionDto[]> {
    return [];
  }

  public async getPositionById(
    _positionId: PositionId,
  ): Promise<PositionDto | null> {
    return null;
  }

  public async closePosition(_positionId: PositionId): Promise<boolean> {
    return true;
  }
}
