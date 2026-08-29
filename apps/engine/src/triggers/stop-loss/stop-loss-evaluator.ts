import type { PositionDto, PriceTickPayload } from "@propfirm/contracts";

export class StopLossEvaluator {
  public shouldTrigger(position: PositionDto, tick: PriceTickPayload): boolean {
    if (!position.stopLoss) return false;
    if (position.side === "BUY") {
      return tick.bid <= position.stopLoss;
    } else {
      return tick.ask >= position.stopLoss;
    }
  }
}
