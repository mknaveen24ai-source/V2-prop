import type { Brand } from "@propfirm/shared/ids";

export type UserId = Brand<string, "UserId">;
export type TradingAccountId = Brand<string, "TradingAccountId">;
export type PayoutId = Brand<string, "PayoutId">;
export type RequestId = Brand<string, "RequestId">;
export type CorrelationId = Brand<string, "CorrelationId">;
