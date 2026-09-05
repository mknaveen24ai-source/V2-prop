import type { NormalizedTick } from "./normalized-tick.js";

export type MarketDataConnectionState = "DISCONNECTED" | "CONNECTING" | "CONNECTED" | "RECOVERING";

export interface MarketDataProviderStatistics {
  readonly ticksReceived: number;
  readonly ticksNormalized: number;
  readonly ticksRejected: number;
  readonly unknownSymbols: number;
  readonly disconnects: number;
  readonly reconnects: number;
}

export interface MarketDataProviderStatus {
  readonly providerId: string;
  readonly connectionState: MarketDataConnectionState;
  readonly feedInstanceId: string | null;
  readonly desiredSubscriptions: readonly string[];
  readonly activeSubscriptions: readonly string[];
  readonly statistics: MarketDataProviderStatistics;
}

export type MarketDataTickHandler = (tick: NormalizedTick) => void | Promise<void>;
export type MarketDataStateHandler = (status: MarketDataProviderStatus) => void;

export interface MarketDataProvider {
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  subscribe(canonicalSymbols: readonly string[]): Promise<void>;
  unsubscribe(canonicalSymbols: readonly string[]): Promise<void>;
  onTick(handler: MarketDataTickHandler): () => void;
  onStateChange(handler: MarketDataStateHandler): () => void;
  status(): MarketDataProviderStatus;
}
