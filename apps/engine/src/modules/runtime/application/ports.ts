import type { EngineHydrationSnapshot } from "../domain/index.js";

export interface EngineHydrationRepository {
  load(): Promise<EngineHydrationSnapshot>;
  ping(): Promise<boolean>;
}

export interface EngineOwnershipPort {
  acquire(): Promise<boolean>;
  release(): Promise<void>;
}

export interface MarketDataReadinessPort {
  isReady(): boolean;
}
