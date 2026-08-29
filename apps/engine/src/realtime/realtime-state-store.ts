/**
 * @apps/engine - Realtime State Store Sibling Module
 */

export interface EngineRealtimeState {
  readonly activeSymbolsCount: number;
  readonly activePositionsCount: number;
  readonly activeAccountsCount: number;
  readonly lastTickTimestampMs: number;
}

export class RealtimeStateStore {
  private state: EngineRealtimeState = {
    activeSymbolsCount: 0,
    activePositionsCount: 0,
    activeAccountsCount: 0,
    lastTickTimestampMs: 0,
  };

  public getState(): EngineRealtimeState {
    return this.state;
  }

  public updateState(partial: Partial<EngineRealtimeState>): void {
    this.state = { ...this.state, ...partial };
  }
}
