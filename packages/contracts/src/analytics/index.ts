import type { AccountId, ISODateString } from "@propfirm/shared";

export interface TraderAnalyticsSummaryDto {
  readonly accountId: AccountId;
  readonly winRate: number;
  readonly profitFactor: number;
  readonly totalTrades: number;
  readonly averageWin: number;
  readonly averageLoss: number;
  readonly sharpeRatio: number;
  readonly maxDrawdownPercent: number;
  readonly calculatedAt: ISODateString;
}

export interface EquityCurvePointDto {
  readonly timestamp: ISODateString;
  readonly equity: number;
  readonly balance: number;
}
