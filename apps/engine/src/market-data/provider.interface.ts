import type { PriceTickPayload } from "@propfirm/contracts";

export type TickListener = (tick: PriceTickPayload) => void;

export interface IEngineMarketDataProvider {
  readonly name: string;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  subscribe(symbol: string): Promise<void>;
  unsubscribe(symbol: string): Promise<void>;
  onTick(listener: TickListener): void;
  isConnected(): boolean;
}
