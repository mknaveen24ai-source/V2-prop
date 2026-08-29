import type {
  AccountId,
  OrderId,
  PositionId,
  ISODateString,
} from "@propfirm/shared";

export type SocketEventType =
  | "PRICE_TICK"
  | "ORDER_UPDATE"
  | "POSITION_UPDATE"
  | "RISK_ALERT"
  | "SUPPORT_MESSAGE"
  | "ACCOUNT_BREACHED";

export interface PriceTickPayload {
  readonly symbol: string;
  readonly bid: number;
  readonly ask: number;
  readonly timestamp: number;
}

export interface OrderUpdatePayload {
  readonly orderId: OrderId;
  readonly accountId: AccountId;
  readonly status: string;
  readonly timestamp: ISODateString;
}

export interface PositionUpdatePayload {
  readonly positionId: PositionId;
  readonly accountId: AccountId;
  readonly unrealizedPnl: number;
  readonly timestamp: ISODateString;
}
