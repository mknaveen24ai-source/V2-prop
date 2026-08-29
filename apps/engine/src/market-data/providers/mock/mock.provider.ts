import type {
  IEngineMarketDataProvider,
  TickListener,
} from "../../provider.interface.js";

export class MockMarketDataProvider implements IEngineMarketDataProvider {
  public readonly name = "MOCK_PROVIDER";
  private connected = false;
  private readonly listeners: Set<TickListener> = new Set();

  public async connect(): Promise<void> {
    this.connected = true;
  }

  public async disconnect(): Promise<void> {
    this.connected = false;
  }

  public async subscribe(_symbol: string): Promise<void> {}

  public async unsubscribe(_symbol: string): Promise<void> {}

  public onTick(listener: TickListener): void {
    this.listeners.add(listener);
  }

  public isConnected(): boolean {
    return this.connected;
  }
}
