import type {
  IEngineMarketDataProvider,
  TickListener,
} from "../../provider.interface.js";

export interface Mt5DwxConfig {
  readonly host: string;
  readonly port: number;
  readonly token: string;
}

export class Mt5DwxProvider implements IEngineMarketDataProvider {
  public readonly name = "MT5_DWX_BRIDGE";
  private connected = false;
  private readonly listeners: Set<TickListener> = new Set();

  constructor(private readonly config: Mt5DwxConfig) {}

  public getConfig(): Mt5DwxConfig {
    return this.config;
  }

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
