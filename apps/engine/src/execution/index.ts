import type { OrderDto, TradeDto } from "@propfirm/contracts";

export interface IExecutionEngine {
  executeOrder(order: OrderDto, executionPrice: number): Promise<TradeDto>;
}

export class ExecutionEngine implements IExecutionEngine {
  public async executeOrder(
    _order: OrderDto,
    _executionPrice: number,
  ): Promise<TradeDto> {
    throw new Error("ExecutionEngine not implemented - scaffold only");
  }
}
