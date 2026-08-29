import type { AccountId, ISODateString } from "@propfirm/shared";

export type ViolationType =
  | "MAX_DAILY_LOSS"
  | "MAX_TOTAL_LOSS"
  | "LEVERAGE_EXCEEDED"
  | "INACTIVITY_TIMEOUT"
  | "WEEKEND_HOLDING_PROHIBITED"
  | "NEWS_TRADING_PROHIBITED";

export interface RiskEventDto {
  readonly id: string;
  readonly accountId: AccountId;
  readonly type: ViolationType;
  readonly details: Record<string, unknown>;
  readonly currentEquity: string;
  readonly breachThreshold: string;
  readonly triggeredAt: ISODateString;
}

export interface RiskEvaluationResultDto {
  readonly accountId: AccountId;
  readonly isBreached: boolean;
  readonly violationType?: ViolationType;
  readonly timestamp: ISODateString;
}
