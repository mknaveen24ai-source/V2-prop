import type {
  OrderId,
  TradeId,
  PositionId,
  AccountId,
  OrderSide,
  OrderType,
  PositionStatus,
  ISODateString,
} from "@propfirm/shared";

export interface PlaceOrderRequestDto {
  readonly accountId: AccountId;
  readonly symbol: string;
  readonly side: OrderSide;
  readonly type: OrderType;
  readonly volume: number;
  readonly price?: number;
  readonly stopLoss?: number;
  readonly takeProfit?: number;
}

export interface OrderDto {
  readonly id: OrderId;
  readonly accountId: AccountId;
  readonly symbol: string;
  readonly side: OrderSide;
  readonly type: OrderType;
  readonly volume: number;
  readonly requestedPrice?: number;
  readonly status: "PENDING" | "FILLED" | "CANCELLED" | "REJECTED";
  readonly createdAt: ISODateString;
}

export interface PositionDto {
  readonly id: PositionId;
  readonly accountId: AccountId;
  readonly symbol: string;
  readonly side: OrderSide;
  readonly volume: number;
  readonly openPrice: number;
  readonly currentPrice: number;
  readonly stopLoss?: number;
  readonly takeProfit?: number;
  readonly unrealizedPnl: number;
  readonly status: PositionStatus;
  readonly openedAt: ISODateString;
}

export interface TradeDto {
  readonly id: TradeId;
  readonly accountId: AccountId;
  readonly positionId: PositionId;
  readonly symbol: string;
  readonly side: OrderSide;
  readonly volume: number;
  readonly openPrice: number;
  readonly closePrice: number;
  readonly realizedPnl: number;
  readonly commission: number;
  readonly swap: number;
  readonly openedAt: ISODateString;
  readonly closedAt: ISODateString;
}
