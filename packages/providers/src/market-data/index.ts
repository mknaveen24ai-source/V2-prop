import type { PriceTickPayload } from "@propfirm/contracts";

export type MarketDataCallback = (tick: PriceTickPayload) => void;

export interface IMarketDataProvider {
  readonly providerName: string;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  subscribeSymbol(symbol: string): Promise<void>;
  unsubscribeSymbol(symbol: string): Promise<void>;
  onTick(callback: MarketDataCallback): void;
  isConnected(): boolean;
}
