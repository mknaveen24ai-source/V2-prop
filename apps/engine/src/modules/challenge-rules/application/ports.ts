import type { NewsActionType, NewsInstrument } from "../domain/index.js";

export interface SettledExecutionMetricsResult {
  readonly executionId: string;
  readonly attemptId: string;
  readonly brokerTradingDay: string;
  readonly classification: "SCALPING" | "NON_SCALPING";
  readonly totalNetProfit: string;
  readonly highestProfitableDay: string;
  readonly consistencyPct: string | null;
  readonly scalpingRealizedNetProfit: string;
  readonly scalpingPct: string | null;
  readonly completionHold: boolean;
  readonly replayed: boolean;
}

export interface ChallengeSettledExecutionMetricsPersistencePort {
  apply(executionId: string): Promise<SettledExecutionMetricsResult>;
}

export interface RecordNewsViolationInput {
  readonly tradingAccountId: string;
  readonly economicEventId: string;
  readonly actionType: NewsActionType;
  readonly logicalActionId: string;
  readonly occurredAt: Date;
  readonly instrument: NewsInstrument;
  readonly relatedOrderId?: string;
  readonly relatedExecutionId?: string;
}

export type RecordNewsViolationResult =
  | { readonly type: "CALENDAR_UNAVAILABLE" }
  | { readonly type: "NOT_RESTRICTED"; readonly reason: "IMPACT" | "WINDOW" | "INSTRUMENT" }
  | {
      readonly type: "RECORDED";
      readonly newsRuleEventId: string;
      readonly eventKey: string;
      readonly violationNumber: number;
      readonly disposition: "WARNING" | "BREACH";
      readonly replayed: boolean;
    };

export interface ChallengeNewsViolationPersistencePort {
  record(input: RecordNewsViolationInput): Promise<RecordNewsViolationResult>;
}
