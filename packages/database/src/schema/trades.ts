import type {
  TradeId,
  AccountId,
  PositionId,
  OrderSide,
} from "@propfirm/shared";

export interface TradeEntity {
  readonly id: TradeId;
  readonly accountId: AccountId;
  readonly positionId: PositionId;
  readonly symbol: string;
  readonly side: OrderSide;
  readonly volume: number;
  readonly openPrice: number;
  readonly closePrice: number;
  readonly realizedPnl: string;
  readonly commission: string;
  readonly swap: string;
  readonly openedAt: Date;
  readonly closedAt: Date;
}
