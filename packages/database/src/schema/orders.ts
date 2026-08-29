import type {
  OrderId,
  AccountId,
  OrderSide,
  OrderType,
} from "@propfirm/shared";

export interface OrderEntity {
  readonly id: OrderId;
  readonly accountId: AccountId;
  readonly symbol: string;
  readonly side: OrderSide;
  readonly type: OrderType;
  readonly volume: number;
  readonly requestedPrice?: number | null;
  readonly status: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}
