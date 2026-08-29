export interface StaleFeedConfig {
  readonly maxTickLatencyMs: number;
}

export class StaleFeedDetector {
  private readonly lastTickTimestamps: Map<string, number> = new Map();

  constructor(private readonly config: StaleFeedConfig) {}

  public recordTick(symbol: string, timestampMs: number): void {
    this.lastTickTimestamps.set(symbol.toUpperCase(), timestampMs);
  }

  public isStale(symbol: string, currentTimestampMs: number): boolean {
    const last = this.lastTickTimestamps.get(symbol.toUpperCase());
    if (!last) return true;
    return currentTimestampMs - last > this.config.maxTickLatencyMs;
  }
}
