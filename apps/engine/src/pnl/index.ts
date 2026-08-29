import type { PositionDto, PriceTickPayload } from "@propfirm/contracts";

export interface IPnlCalculator {
  calculateUnrealizedPnl(position: PositionDto, tick: PriceTickPayload): number;
}

export class PnlCalculator implements IPnlCalculator {
  public calculateUnrealizedPnl(
    _position: PositionDto,
    _tick: PriceTickPayload,
  ): number {
    return 0;
  }
}
