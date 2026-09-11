import type { AcceptedQuote } from "../../market-data/domain/index.js";
import type { HydratedTradingAccount } from "../../runtime/domain/index.js";
import type { TraderRealtimeRiskFreshness } from "../domain/index.js";

export interface TraderRealtimeSocket {
  readonly readyState: number;
  readonly bufferedAmount: number;
  send(data: string, callback?: (error?: Error) => void): void;
  close(code?: number, reason?: string): void;
  terminate(): void;
}

export interface TraderRealtimeAuthentication {
  readonly userId: string;
  readonly accountIds: readonly string[];
}

export interface TraderRealtimeAuthenticatorPort {
  authenticate(token: string): Promise<TraderRealtimeAuthentication>;
}

export interface TraderRealtimeStateSourcePort {
  account(accountId: string): HydratedTradingAccount | undefined;
  riskFreshness(accountId: string): TraderRealtimeRiskFreshness;
  latestQuote(symbol: string): AcceptedQuote | undefined;
}

export interface TraderRealtimeRuntimePort {
  status(): Readonly<{ ready: boolean }>;
  readonly hotState: Readonly<{
    getAccount(accountId: string): HydratedTradingAccount | undefined;
    accountIdsForUser(userId: string): readonly string[];
  }> | null;
}

export interface TraderRealtimeSessionQueryPort {
  query<Row extends Record<string, unknown>>(
    text: string,
    parameters: readonly unknown[],
  ): Promise<{ readonly rows: Row[] }>;
}
