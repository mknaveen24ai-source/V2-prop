import type { EngineHydrationSnapshot, EngineReconciliationIssue } from "../domain/index.js";

export interface EngineHydrationRepository {
  load(): Promise<EngineHydrationSnapshot>;
  ping(): Promise<boolean>;
}

export interface EngineOwnershipPort {
  acquire(): Promise<boolean>;
  release(): Promise<void>;
  onLoss?(handler: (error: unknown) => void): () => void;
}

export interface EngineDailyRiskRecoveryPort {
  recover(): Promise<void>;
  quarantine?(issues: readonly EngineReconciliationIssue[]): Promise<void>;
}

export interface EngineMarketDataPort {
  start(requiredCanonicalSymbols: readonly string[]): Promise<void>;
  updateRequiredSymbols(requiredCanonicalSymbols: readonly string[]): void;
  isReady(): boolean;
  isReadyForAcceptedTick?(capability: unknown): boolean;
  reconcile(): boolean;
  onStateChange(handler: () => void): () => void;
  stopAccepting(): void;
  stop(): Promise<void>;
}
