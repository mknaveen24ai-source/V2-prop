/**
 * @apps/engine - Core Engine State
 */

export interface EngineSnapshot {
  readonly snapshotId: string;
  readonly timestamp: number;
  readonly activeAccountsCount: number;
  readonly activePositionsCount: number;
}

export interface IEngineStateStore {
  createSnapshot(): Promise<EngineSnapshot>;
  restoreSnapshot(snapshotId: string): Promise<boolean>;
}

export class EngineStateStore implements IEngineStateStore {
  public async createSnapshot(): Promise<EngineSnapshot> {
    return {
      snapshotId: `snap_${Date.now()}`,
      timestamp: Date.now(),
      activeAccountsCount: 0,
      activePositionsCount: 0,
    };
  }

  public async restoreSnapshot(_snapshotId: string): Promise<boolean> {
    return true;
  }
}
