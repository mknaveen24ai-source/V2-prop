import type { PositionDto, PriceTickPayload } from "@propfirm/contracts";

export class TakeProfitEvaluator {
  public shouldTrigger(position: PositionDto, tick: PriceTickPayload): boolean {
    if (!position.takeProfit) return false;
    if (position.side === "BUY") {
      return tick.bid >= position.takeProfit;
    } else {
      return tick.ask <= position.takeProfit;
    }
  }
}
