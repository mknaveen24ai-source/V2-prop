import type { OrderDto, PlaceOrderRequestDto } from "@propfirm/contracts";

export interface IOrderRouter {
  routeOrder(request: PlaceOrderRequestDto): Promise<OrderDto>;
  cancelOrder(orderId: string): Promise<boolean>;
}

export class OrderRouter implements IOrderRouter {
  public async routeOrder(_request: PlaceOrderRequestDto): Promise<OrderDto> {
    throw new Error("OrderRouter method not implemented - scaffold only");
  }

  public async cancelOrder(_orderId: string): Promise<boolean> {
    return true;
  }
}
