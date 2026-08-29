/**
 * @apps/engine - Health Monitor Sibling Module
 */

export interface EngineHealthStatus {
  readonly isHealthy: boolean;
  readonly marketDataConnected: boolean;
  readonly memoryUsageMb: number;
  readonly uptimeSeconds: number;
}

export class EngineHealthMonitor {
  private readonly startTime = Date.now();

  public getHealth(marketDataConnected: boolean): EngineHealthStatus {
    const mem = process.memoryUsage();
    return {
      isHealthy: marketDataConnected,
      marketDataConnected,
      memoryUsageMb: Math.round(mem.heapUsed / 1024 / 1024),
      uptimeSeconds: Math.floor((Date.now() - this.startTime) / 1000),
    };
  }
}
