import type {
  EngineHydrationSnapshot,
  EngineReconciliationIssue,
  HydratedTradingAccount,
} from "../domain/index.js";

export interface EngineHydrationRepository {
  load(): Promise<EngineHydrationSnapshot>;
  /** One account from durable truth; absent repositories fall back to `load()`. */
  loadAccount?(accountId: string): Promise<HydratedTradingAccount | null>;
  ping(): Promise<boolean>;
}

export interface EngineOwnershipPort {
  acquire(): Promise<boolean>;
  release(): Promise<void>;
  onLoss?(handler: (error: unknown) => void): () => void;
}

export interface EngineDailyRiskRecoveryPort {
  recover(): Promise<void>;
  /** Boundary recovery for one account (R-07 per-account re-check between full passes). */
  recoverAccount?(accountId: string): Promise<void>;
  quarantine?(issues: readonly EngineReconciliationIssue[]): Promise<void>;
}

export interface EngineMarketDataPort {
  start(requiredCanonicalSymbols: readonly string[]): Promise<void>;
  updateRequiredSymbols(requiredCanonicalSymbols: readonly string[]): void;
  /** PF-03: true when `updateRequiredSymbols` would accept this symbol. Pure, no side effect. */
  acceptsRequiredSymbol?(symbol: string): boolean;
  isReady(): boolean;
  /** PF-07: reconciled process authority, ignoring a transient accepted-tick backlog. Absent
   * ports fall back to `isReady()`. */
  hasProcessAuthority?(): boolean;
  /** PF-07: true once no accepted tick is queued or in flight; false on timeout or lost
   * authority. Never called inside an account lane. */
  whenAcceptedTicksDrained?(timeoutMilliseconds: number): Promise<boolean>;
  isReadyForAcceptedTick?(capability: unknown): boolean;
  /** Typed per-symbol executable availability; null when a genuine current quote is usable. */
  symbolAvailability?(symbol: string): string | null;
  /** Executable availability across configured and required symbols, for readiness reports. */
  availability?(): Readonly<{
    configuredSymbols: number;
    executableSymbols: number;
    unavailableRequiredSymbols: readonly string[];
  }>;
  reconcile(): boolean;
  onStateChange(handler: () => void): () => void;
  stopAccepting(): void;
  stop(): Promise<void>;
}
