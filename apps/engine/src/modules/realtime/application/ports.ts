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

export interface TraderRealtimeSessionReference {
  readonly userId: string;
  readonly sessionId: string;
  readonly tokenVersion: string;
}

export interface TraderRealtimeSessionIdentity extends TraderRealtimeSessionReference {
  readonly sessionExpiresAt: string;
}

export interface TraderRealtimeAuthentication extends TraderRealtimeSessionIdentity {
  readonly accountIds: readonly string[];
}

export interface TraderRealtimeAuthenticatorPort {
  authenticate(token: string): Promise<TraderRealtimeAuthentication>;
  validateSession(identity: TraderRealtimeSessionReference): Promise<TraderRealtimeSessionIdentity>;
}

export interface TraderRealtimeTicketVerifierPort {
  consume(ticket: string): Promise<TraderRealtimeSessionIdentity>;
  validate(identity: TraderRealtimeSessionReference): Promise<TraderRealtimeSessionIdentity>;
}

export interface TraderRealtimeStateSourcePort {
  account(accountId: string): HydratedTradingAccount | undefined;
  riskFreshness(accountId: string): TraderRealtimeRiskFreshness;
  latestQuote(symbol: string): AcceptedQuote | undefined;
}

export interface TraderRealtimeRuntimePort {
  status(): Readonly<{ ready: boolean; realtimeReady: boolean }>;
  isAccountQuarantined?(accountId: string): boolean;
  readonly hotState: Readonly<{
    getAccount(accountId: string): HydratedTradingAccount | undefined;
    accountIdsForUser(userId: string): readonly string[];
  }> | null;
}
