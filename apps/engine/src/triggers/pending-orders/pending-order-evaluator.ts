import type { OrderDto, PriceTickPayload } from "@propfirm/contracts";

export class PendingOrderEvaluator {
  public shouldTrigger(order: OrderDto, tick: PriceTickPayload): boolean {
    if (!order.requestedPrice) return false;
    if (order.side === "BUY") {
      return tick.ask <= order.requestedPrice;
    } else {
      return tick.bid >= order.requestedPrice;
    }
  }
}
